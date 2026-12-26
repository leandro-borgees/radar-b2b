/**
 * Resposta automática no WhatsApp (Cloud API oficial). Tudo que o cliente lê vem de composeReply:
 * texto fixo, base pública aprovada e nomes do catálogo, sem preço, prazo ou estoque.
 * Encaminhamento humano não envia nada: marca a conversa e deixa o contexto na qualificação.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkEligibility, must } from "@/modules/whatsapp/context";
import { isWhatsApp } from "@/modules/whatsapp/conversations";
import { isOptOut } from "@/modules/whatsapp/eligibility";
import { replayStatuses } from "@/modules/whatsapp/inbound";
import { dispatch, queueMessage } from "@/modules/whatsapp/send";
import { handOff } from "./handoff";
import { parsePolicy } from "./policy";
import type { Ai } from "./rules";
import { holdReason } from "@/modules/skills/active";
import { createQuoteDraft, openFromConversation, qualifyLead } from "./service";

/** Teto contra conversa em laço com outro robô. */
export const MAX_AUTO_24H = 3;

export type ReplyOutcome = { sent: boolean; reason: string; needsHuman?: boolean; quoteId?: string; opportunityId?: string; status?: string };

type Conv = { id: string; contact_id: string | null; opportunity_id: string | null; status: string; assignee_id: string | null };
type Msg = { id: string; direction: string; body: string | null; idempotency_key: string | null };

export async function autoReply(db: SupabaseClient, ws: string, o: {
  conversationId: string; messageId: string; timezone: string; rules: Record<string, number>; ai?: Ai;
  step?: <T>(tool: string, fn: () => Promise<T>) => Promise<T>; now?: Date;
}): Promise<ReplyOutcome> {
  const now = o.now ?? new Date();
  const stop = (reason: string, extra: Partial<ReplyOutcome> = {}): ReplyOutcome => ({ sent: false, reason, ...extra });
  const settings = must(await db.from("radar_settings").select("channels,automations_paused").eq("workspace_id", ws).maybeSingle()) as
    { channels: unknown; automations_paused: boolean } | null;
  const policy = parsePolicy(settings?.channels);
  if (!policy.autoReply) return stop("Resposta automática desligada.");
  if (settings?.automations_paused) return stop("Automações interrompidas.");

  const conv = must(await db.from("conversations").select("id,contact_id,opportunity_id,status,assignee_id")
    .eq("workspace_id", ws).eq("id", o.conversationId).maybeSingle()) as Conv | null;
  if (!conv?.contact_id) return stop("Conversa sem contato.");
  const channel = must(await db.from("conversations").select("phone").eq("workspace_id", ws).eq("id", conv.id).single()) as { phone: string };
  if (channel.phone.startsWith("web:")) return stop("Conversa do webchat.");
  if (!isWhatsApp(channel.phone)) return stop("Conversa de e-mail.");
  if (conv.status !== "open") return stop("Conversa aguardando pessoa ou encerrada.");
  if (conv.assignee_id) return stop("Conversa assumida por uma pessoa.");

  const since = new Date(now.getTime() - 86400_000).toISOString();
  const recent = must(await db.from("messages").select("id,direction,body,idempotency_key").eq("workspace_id", ws)
    .eq("conversation_id", conv.id).gte("created_at", since).order("created_at", { ascending: false }).limit(50)) as Msg[];
  const inbound = recent.find((m) => m.direction === "in");
  if (inbound?.id !== o.messageId) return stop("Há mensagem mais nova do cliente.");
  const automatic = (m: Msg) => !!m.idempotency_key && /^(auto|seq|proposal):/.test(m.idempotency_key);
  if (recent.some((m) => m.direction === "manual_log" || (m.direction === "out" && !automatic(m)))) {
    return stop("Uma pessoa está conduzindo a conversa.");
  }
  if (isOptOut(inbound.body)) return stop("Contato pediu para sair.");

  const handoff = async (reason: string, extra: Partial<ReplyOutcome> = {}) => {
    await handOff(db, ws, { conversationId: conv.id, opportunityId: extra.opportunityId ?? conv.opportunity_id, reason, now });
    return stop(reason, { needsHuman: true, ...extra });
  };
  const key = `auto:${o.messageId}`;
  if (recent.filter((m) => m.idempotency_key?.startsWith("auto:") && m.idempotency_key !== key).length >= MAX_AUTO_24H) {
    return handoff("Limite de respostas automáticas atingido.");
  }
  if (!inbound.body?.trim()) return handoff("Mensagem sem texto (mídia).");

  const opportunityId = conv.opportunity_id ?? await openFromConversation(db, ws, conv.id);
  const q = await qualifyLead(db, ws, opportunityId, { timezone: o.timezone, rules: o.rules, ai: o.ai, step: o.step });
  if (!q) return stop("Lead não encontrado.");
  if (q.needsHuman) return handoff(q.handoffReason ?? "Encaminhado para uma pessoa.", { opportunityId });
  const held = q.skillFresh ? await holdReason(db, ws, q.skill) : null;
  if (held) return handoff(held, { opportunityId });

  let quoteId: string | undefined;
  if (policy.billedBy && q.fields.product && q.fields.quantity) {
    const create = () => createQuoteDraft(db, ws, {
      opportunityId, billedBy: policy.billedBy, productIds: [], timezone: o.timezone, rules: o.rules,
    });
    try {
      quoteId = (await (o.step ? o.step("quotes.draft", create) : create())).quoteId;
    } catch (e) {
      // Carteira protegida ou ferramenta desativada: o rascunho fica para uma pessoa.
      console.warn("rascunho automático", opportunityId, e instanceof Error ? e.message : e);
    }
  }

  const extra = { opportunityId, quoteId };
  const previous = must(await db.from("messages").select("id").eq("workspace_id", ws).eq("idempotency_key", key).maybeSingle()) as { id: string } | null;
  const refusal = await checkEligibility(db, ws, {
    contactId: conv.contact_id, template: null, automated: true, marketing: false,
    fromHour: policy.fromHour, toHour: policy.toHour, excludeMessageId: previous?.id, now,
  });
  if (refusal) return stop(refusal.reason, extra);
  // Efeito externo: passa pela allowlist do agente (desativar a ferramenta ou reduzir a autonomia barra).
  // Fila e envio juntos: recusada, nada fica na fila.
  // A qualificação pode demorar: uma pessoa pode ter assumido, ou o cliente escrito de novo, nesse intervalo.
  const current = must(await db.from("conversations").select("status,assignee_id").eq("workspace_id", ws).eq("id", conv.id).single()) as
    { status: string; assignee_id: string | null };
  if (current.status !== "open" || current.assignee_id) return stop("Conversa assumida por uma pessoa.", extra);
  const newest = must(await db.from("messages").select("id").eq("workspace_id", ws).eq("conversation_id", conv.id)
    .eq("direction", "in").order("created_at", { ascending: false }).limit(1)) as { id: string }[];
  if (newest[0]?.id !== o.messageId) return stop("Há mensagem mais nova do cliente.", extra);
  const send = async () => {
    const queued = await queueMessage(db, ws, {
      conversationId: conv.id, body: q.suggestedReply, idempotencyKey: key,
      spec: { automated: true, fromHour: policy.fromHour, toHour: policy.toHour },
    });
    // Envio real ou simulado (ALLOW_LIVE_SEND) é decidido no único ponto de envio.
    return dispatch(db, ws, queued.id);
  };
  const sent = await (o.step ? o.step("whatsapp.reply", send) : send());
  if (sent.status === "accepted") await replayStatuses(db, ws, sent.id);
  const ok = sent.status === "accepted" || sent.status === "recorded";
  return { sent: ok, reason: sent.status_detail ?? "Enviada.", status: sent.status, ...extra };
}
