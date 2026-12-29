/**
 * Webchat do site público, sobre o mesmo núcleo de conversas do WhatsApp (conversations/messages).
 * A conversa usa o "telefone" `web:<hash do token>`: o token nunca é gravado e nada ali é enviável
 * pelo WhatsApp. Desligado por padrão (radar_settings.channels.webchat.enabled).
 * O visitante só recebe o que foi escrito nesta sessão: a identificação não é verificada, então
 * nenhum dado do cadastro entra na resposta.
 */
import { promptGuidance } from "@/modules/learning/texts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { newToken, sha256 } from "@/lib/crypto";
import { phoneE164, today } from "@/lib/format";
import { createOpportunity, upsertCompany, upsertContact } from "@/modules/crm/service";
import { recordTouchpoint } from "@/modules/marketing/attribution";
import { classify } from "@/modules/marketing/channels";
import { parseOrigin } from "@/modules/site/origin";
import { emergencyReason } from "@/modules/maintenance/emergency";
import { preflight } from "@/modules/quality/preflight";
import { messageReview } from "@/modules/quality/semantic";
import { fetchAll } from "@/modules/reports/fetch";
import { must } from "@/modules/whatsapp/context";
import { parsePolicy } from "./policy";
import { activeSkill, holdReason, traced } from "@/modules/skills/active";
import { askCounts, askedBefore, qualify, type Ai, type Key } from "./rules";
import { handOff } from "./handoff";
import { createQuoteDraft, loadCatalog, loadKnowledge, qualifyLead, SENT } from "./service";

export const SESSION_HOURS = 24;
export const MAX_MESSAGES = 40;
export const MAX_LENGTH = 1000;

export type WebchatPolicy = { enabled: boolean; ai: boolean };
export function parseWebchat(channels: unknown): WebchatPolicy {
  const p = ((channels as { webchat?: Record<string, unknown> } | null)?.webchat ?? {}) as Record<string, unknown>;
  return { enabled: p.enabled === true, ai: p.ai === true };
}

const token = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
const slug = z.string().regex(/^[a-z0-9-]{2,40}$/);
export const webchatSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("send"), slug, token: token.optional(), messageId: z.string().uuid(),
    text: z.string().trim().min(1).max(MAX_LENGTH), tracking: z.record(z.string(), z.string().max(300)).optional(),
    page: z.string().max(200).optional(), website: z.string().max(0).optional(),
  }),
  z.object({
    action: z.literal("identify"), slug, token, name: z.string().trim().min(2).max(120), company: z.string().trim().max(160).default(""),
    phone: z.string().trim().max(30).default(""), email: z.union([z.literal(""), z.string().trim().email().max(160)]).default(""),
  }),
  z.object({ action: z.literal("history"), slug, token }),
]);
export type WebchatInput = z.infer<typeof webchatSchema>;

export type WebchatMessage = { from: "visitor" | "assistant" | "person"; text: string; at: string };
export type WebchatResult =
  | { token: string; messages: WebchatMessage[]; handoff: boolean; needsContact: boolean; identified: boolean }
  | { error: string; status: number };

type Meta = { channel: "webchat"; expires_at: string; tracking?: Record<string, string>; page?: string; name?: string; company?: string };
type Conv = { id: string; contact_id: string | null; opportunity_id: string | null; status: string; assignee_id: string | null; referral: Meta };
type Workspace = { id: string; timezone: string; commercial_rules: Record<string, number> };
export type Deps = { ai?: (workspaceId: string) => Ai; ip?: string; now?: Date };

export const webPhone = (t: string) => `web:${sha256(t)}`;
const COLS = "id,contact_id,opportunity_id,status,assignee_id,referral";
const fail = (error: string, status: number) => ({ error, status });

async function hit(db: SupabaseClient, bucket: string, max: number, seconds: number) {
  return !!must(await db.rpc("hit_rate_limit", { p_bucket: bucket, p_max: max, p_window_seconds: seconds }));
}

/**
 * Troca o token de todas as sessões abertas: o que o visitante guarda deixa de valer e ele começa outra
 * conversa. O histórico fica. O token novo não é entregue a ninguém. Devolve quantas sessões caíram.
 */
export async function rotateWebchatTokens(db: SupabaseClient, ws: string, now = new Date()) {
  const rows = await fetchAll<{ id: string; status: string; referral: Meta | null }>((a, b) => db.from("conversations")
    .select("id,status,referral").eq("workspace_id", ws).like("phone", "web:%").order("id").range(a, b) as never);
  // Conversa encerrada pode ser reaberta: o token dela também cai. A contagem devolvida é só das abertas.
  const live = rows.filter((r) => Date.parse(r.referral?.expires_at ?? "") > now.getTime());
  for (const r of live) must(await db.from("conversations").update({ phone: webPhone(newToken()) }).eq("workspace_id", ws).eq("id", r.id));
  return live.filter((r) => r.status !== "closed").length;
}

export async function handleWebchat(db: SupabaseClient, input: WebchatInput, deps: Deps = {}): Promise<WebchatResult> {
  const now = deps.now ?? new Date();
  const ws = must(await db.from("workspaces").select("id,timezone,commercial_rules").eq("slug", input.slug).maybeSingle()) as Workspace | null;
  if (!ws) return fail("Site não encontrado.", 404);
  const settings = must(await db.from("radar_settings").select("channels,automations_paused").eq("workspace_id", ws.id).maybeSingle()) as
    { channels: unknown; automations_paused: boolean } | null;
  const chat = parseWebchat(settings?.channels);
  if (!chat.enabled) return fail("Atendimento pelo site indisponível.", 404);

  let secret = input.token;
  // Sempre pela operação do endereço: token de outra operação não é achado aqui.
  const find = async (t: string) => must(await db.from("conversations").select(COLS).eq("workspace_id", ws.id)
    .eq("phone", webPhone(t)).maybeSingle()) as Conv | null;
  let conv: Conv | null = null;
  if (secret) {
    conv = await find(secret);
    if (!conv) return fail("Sessão inválida. Comece uma nova conversa.", 401);
    if (!(Date.parse(conv.referral?.expires_at) > now.getTime()) || conv.status === "closed") {
      return fail("Conversa encerrada. Comece uma nova.", 410);
    }
  } else if (input.action === "send") {
    if (!await hit(db, `webchat-new:${ws.id}:${sha256(deps.ip ?? "")}`, 5, 3600) || !await hit(db, `webchat-ws:${ws.id}`, 100, 3600)) {
      return fail("Muitas conversas novas. Tente mais tarde.", 429);
    }
    secret = newToken();
    const tracked: Record<string, string> = { ...parseOrigin(input.tracking) } as never;
    delete tracked.channel;
    const meta: Meta = { channel: "webchat", expires_at: new Date(now.getTime() + SESSION_HOURS * 3600_000).toISOString(), tracking: tracked, page: input.page };
    must(await db.from("conversations").insert({ workspace_id: ws.id, phone: webPhone(secret), referral: meta }));
    conv = await find(secret);
  }
  if (!conv || !secret) return fail("Sessão inválida.", 401);

  if (input.action === "send") {
    const inKey = `webchat:in:${conv.id}:${input.messageId}`;
    const known = must(await db.from("messages").select("id").eq("workspace_id", ws.id).eq("idempotency_key", inKey).maybeSingle());
    if (!known) {
      const sent = await db.from("messages").select("id", { count: "exact", head: true })
        .eq("workspace_id", ws.id).eq("conversation_id", conv.id).eq("direction", "in");
      must(sent);
      if ((sent.count ?? 0) >= MAX_MESSAGES) return fail("Limite de mensagens desta conversa atingido.", 429);
      if (!await hit(db, `webchat-msg:${conv.id}`, 8, 60) || !await hit(db, `webchat-day:${ws.id}`, 1000, 86_400)) {
        return fail("Muitas mensagens seguidas. Aguarde um instante.", 429);
      }
      const saved = await db.from("messages").insert({
        workspace_id: ws.id, conversation_id: conv.id, direction: "in", status: "received", body: input.text,
        idempotency_key: inKey, created_at: now.toISOString(),
      });
      if (saved.error && saved.error.code !== "23505") throw new Error(saved.error.message);
      must(await db.from("conversations").update({ last_inbound_at: now.toISOString() }).eq("workspace_id", ws.id).eq("id", conv.id));
    }
    // Pessoa no comando ou automações paradas: só registra.
    if (conv.status === "open" && !conv.assignee_id && !settings?.automations_paused) {
      await answer(db, ws, conv, `webchat:out:${conv.id}:${input.messageId}`, chat.ai ? deps.ai?.(ws.id) : undefined, chat.ai, now);
    }
    if (conv.opportunity_id) await syncCrm(db, ws, conv.opportunity_id, parsePolicy(settings?.channels).billedBy);
  }

  if (input.action === "identify" && !conv.contact_id) {
    const phone = input.phone ? phoneE164(input.phone) : null;
    if (input.phone && !phone) return fail("Telefone inválido. Informe com DDD.", 400);
    if (!phone && !input.email) return fail("Informe um telefone ou e-mail.", 400);
    if (!await hit(db, `webchat-id:${ws.id}:${sha256(phone ?? input.email.toLowerCase())}`, 5, 3600)) {
      return fail("Muitas tentativas. Tente mais tarde.", 429);
    }
    conv = await identify(db, ws, conv, { name: input.name, company: input.company, phone, email: input.email.toLowerCase() || null });
    await syncCrm(db, ws, conv.opportunity_id!, parsePolicy(settings?.channels).billedBy);
  }

  const current = (await find(secret))!;
  const rows = must(await db.from("messages").select("direction,body,created_at").eq("workspace_id", ws.id)
    .eq("conversation_id", current.id).in("direction", ["in", "out", "manual_log"]).order("created_at").limit(200)) as
    { direction: string; body: string | null; created_at: string }[];
  const handoff = current.status !== "open" || !!current.assignee_id;
  const inbound = rows.filter((r) => r.direction === "in").map((r) => r.body ?? "");
  return {
    token: secret, handoff, identified: !!current.contact_id,
    needsContact: !current.contact_id && inbound.length > 0 && (handoff || /\d{2,}/.test(inbound.join(" "))),
    messages: rows.map((r) => ({
      from: r.direction === "in" ? "visitor" : r.direction === "out" ? "assistant" : "person",
      text: r.body ?? "", at: new Date(r.created_at).toISOString(),
    })),
  };
}

export async function sessionTexts(db: SupabaseClient, workspaceId: string, conversationId: string) {
  const rows = must(await db.from("messages").select("body").eq("workspace_id", workspaceId).eq("conversation_id", conversationId)
    .eq("direction", "in").order("created_at").limit(MAX_MESSAGES)) as { body: string | null }[];
  return rows.map((r) => r.body ?? "");
}

/** Resposta montada pelo mesmo motor do atendimento: texto fixo, base pública e nomes do catálogo. Sem preço. */
async function answer(db: SupabaseClient, ws: Workspace, conv: Conv, key: string, ai: Ai | undefined, aiOn: boolean, now: Date) {
  if (must(await db.from("messages").select("id").eq("workspace_id", ws.id).eq("idempotency_key", key).maybeSingle())) return;
  // Pausa de "Tudo": o assistente também não responde; a conversa fica para uma pessoa.
  if (await emergencyReason(db, ws.id, "all")) {
    must(await db.from("conversations").update({ status: "needs_human" }).eq("workspace_id", ws.id).eq("id", conv.id));
    return;
  }
  const [{ catalog, kits }, knowledge, texts] = await Promise.all([
    loadCatalog(db, ws.id, ws.commercial_rules), loadKnowledge(db, ws.id), sessionTexts(db, ws.id, conv.id),
  ]);
  const meta = conv.referral;
  const skill = ai ? await activeSkill(db, ws.id, "qualificar-inbound") : null;
  const run = traced(db, ws.id, skill, "attendance", ai);
  // Aqui todas as respostas anteriores vêm antes da mensagem que está sendo respondida.
  const sent = must(await db.from("messages").select("body").eq("workspace_id", ws.id).eq("conversation_id", conv.id)
    .eq("direction", "out").in("status", SENT).order("created_at", { ascending: false }).limit(MAX_MESSAGES)) as { body: string | null }[];
  const q = await qualify({
    today: today(ws.timezone), texts, form: { responsible: meta.name, company: meta.company }, record: {}, operator: {},
    name: meta.name ?? null, catalog, kits, knowledge, guidance: await promptGuidance(db, ws.id, "attendance") + (skill?.guidance ?? ""),
    asked: askedBefore(sent.map((m) => m.body)), askCounts: askCounts(sent.map((m) => m.body)),
    lastAsked: Object.keys(askCounts(sent.slice(0, 1).map((m) => m.body))) as Key[],
  }, run.fn);
  // Skill em SUGESTÃO ou APROVAÇÃO: a resposta espera uma pessoa.
  const held = await holdReason(db, ws.id, run.used());
  if (held) {
    await handOff(db, ws.id, { conversationId: conv.id, opportunityId: conv.opportunity_id, reason: [q.needsHuman ? q.handoffReason : null, held].filter(Boolean).join("; "), now });
    return;
  }
  let body = q.suggestedReply;
  if (!conv.contact_id && (q.needsHuman || (q.fields.product && q.fields.quantity))) {
    body += "\n\nPara recebermos o seu pedido, deixe seu nome e um contato no formulário abaixo.";
  }
  const quality = await preflight(db, ws.id, {
    channel: "webchat", origin: "automated", subjectId: key, to: "web:", text: body, conversationId: conv.id,
    opportunityId: conv.opportunity_id, now,
    // Chat com a IA desligada pela empresa não chama a IA para revisar.
    review: aiOn ? messageReview(ws.id) : undefined,
  });
  // A revisão demora: a pausa pode ter sido ligada enquanto isso.
  if (quality.reviewed && await emergencyReason(db, ws.id, "all")) {
    must(await db.from("conversations").update({ status: "needs_human" }).eq("workspace_id", ws.id).eq("id", conv.id));
    return;
  }
  // Retida: o visitante não recebe o texto e uma pessoa assume.
  if (!quality.allowed) {
    await handOff(db, ws.id, { conversationId: conv.id, opportunityId: conv.opportunity_id, reason: "Resposta retida pelo fiscal de qualidade", now });
    return;
  }
  const saved = await db.from("messages").insert({
    workspace_id: ws.id, conversation_id: conv.id, direction: "out", body, idempotency_key: key,
    // "received" fica fora das contagens de envio do WhatsApp: nada saiu por provedor.
    status: "received", status_detail: "Exibida no webchat", created_at: new Date(now.getTime() + 1).toISOString(),
  });
  if (saved.error && saved.error.code !== "23505") throw new Error(saved.error.message);
  if (q.needsHuman) await handOff(db, ws.id, { conversationId: conv.id, opportunityId: conv.opportunity_id, reason: q.handoffReason ?? "Encaminhado para uma pessoa", now });
}

async function identify(db: SupabaseClient, ws: Workspace, conv: Conv, o: { name: string; company: string; phone: string | null; email: string | null }): Promise<Conv> {
  const company = o.company ? await upsertCompany(db, ws.id, { name: o.company }) : null;
  const contact = await upsertContact(db, ws.id, { name: o.name, phone: o.phone, email: o.email, companyId: company?.id ?? null, source: "webchat" });
  const origin = parseOrigin(conv.referral.tracking);
  const created = await createOpportunity(db, ws.id, {
    title: `Webchat: ${o.company || o.name}`, signal: "confirmed_interest", signalReason: "Contato recebido pelo chat do site",
    companyId: company?.id ?? null, contactId: contact.id, origin, dedupeKey: `web:${conv.id}`, inbound: true,
  });
  if (created.blocked) throw new Error("Não foi possível abrir a oportunidade.");
  const first = must(await db.from("messages").select("created_at").eq("workspace_id", ws.id).eq("conversation_id", conv.id)
    .eq("direction", "in").order("created_at").limit(1)) as { created_at: string }[];
  if (created.created && first[0]) {
    must(await db.from("opportunities").update({ inbound_at: new Date(first[0].created_at).toISOString() }).eq("workspace_id", ws.id).eq("id", created.id));
  }
  // Nenhuma permissão de WhatsApp é concedida: a posse do número não foi provada.
  const referral = { ...conv.referral, name: o.name, company: o.company || undefined };
  must(await db.from("conversations").update({ contact_id: contact.id, opportunity_id: created.id, referral }).eq("workspace_id", ws.id).eq("id", conv.id));
  await recordTouchpoint(db, ws.id, {
    opportunityId: created.id, kind: "quote_request", origin, dedupeKey: `webchat:${conv.id}`, channel: classify(origin as never) ?? "site",
  }).catch((e) => console.error("touchpoint", e instanceof Error ? e.message : e));
  return { ...conv, contact_id: contact.id, opportunity_id: created.id, referral };
}

/** Qualificação no CRM e, com faturamento configurado, rascunho calculado no servidor. Falha não derruba o chat. */
async function syncCrm(db: SupabaseClient, ws: Workspace, opportunityId: string, billedBy: string) {
  try {
    const q = await qualifyLead(db, ws.id, opportunityId, { timezone: ws.timezone, rules: ws.commercial_rules });
    if (q && !q.needsHuman && billedBy && q.fields.product && q.fields.quantity) {
      await createQuoteDraft(db, ws.id, { opportunityId, billedBy, productIds: [], timezone: ws.timezone, rules: ws.commercial_rules });
    }
  } catch (e) {
    console.warn("webchat no CRM", opportunityId, e instanceof Error ? e.message : e);
  }
}
