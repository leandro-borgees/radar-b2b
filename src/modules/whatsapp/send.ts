import type { SupabaseClient } from "@supabase/supabase-js";
import { isWhatsApp } from "./conversations";
import { flag } from "@/lib/env";
import { release, reserveSlot } from "@/lib/reserve";
import { preflight } from "@/modules/quality/preflight";
import { messageReview } from "@/modules/quality/semantic";
import { UNREADABLE, emergencyReason } from "@/modules/maintenance/emergency";
import { TEMPLATE_COLS, checkEligibility, dailyLimit, must, type Template } from "./context";
import { MetaError, getConnection, getToken, graph } from "./meta";

export const SIMULATED = "SIMULADO: nenhuma mensagem foi enviada.";
export const SENDING = "Enviando";
export const UNKNOWN = "Resultado desconhecido: confira no WhatsApp antes de reenviar.";
export const CANCELLED = "Cancelado";

export type SendSpec = {
  params?: string[]; automated?: boolean; marketing?: boolean; fromHour?: number; toHour?: number; templateId?: string;
};
export type OutMedia = { kind: "image" | "document"; id: string; filename?: string; mime?: string };
export type Message = {
  id: string; conversation_id: string; body: string | null; status: string; status_detail: string | null;
  media: { send?: SendSpec; file?: OutMedia } | null; template_id: string | null; idempotency_key: string | null;
};
const COLS = "id, conversation_id, body, status, status_detail, media, template_id, idempotency_key";

export const renderTemplate = (body: string, params: string[] = []) =>
  body.replace(/\{\{(\d+)\}\}/g, (m, n) => params[Number(n) - 1] ?? m);
export const placeholderCount = (body: string) => new Set(body.match(/\{\{\d+\}\}/g) ?? []).size;

/** Registra a intenção de envio. Mesma idempotencyKey devolve a mesma mensagem. */
export async function queueMessage(admin: SupabaseClient, workspaceId: string, m: {
  conversationId: string; body: string; idempotencyKey: string; spec?: SendSpec; file?: OutMedia;
  actorId?: string | null; scheduledFor?: Date;
}): Promise<Message> {
  const { error } = await admin.from("messages").insert({
    workspace_id: workspaceId, conversation_id: m.conversationId, direction: "out", body: m.body,
    idempotency_key: m.idempotencyKey, status: "queued", template_id: m.spec?.templateId ?? null,
    actor_id: m.actorId ?? null, media: { send: m.spec ?? {}, ...(m.file ? { file: m.file } : {}) },
    status_detail: m.scheduledFor ? `Agendado para ${m.scheduledFor.toISOString()}` : null,
  });
  if (error && error.code !== "23505") throw new Error(error.message);
  return must(await admin.from("messages").select(COLS).eq("workspace_id", workspaceId)
    .eq("idempotency_key", m.idempotencyKey).single()) as Message;
}

const claimable = (m: Message) =>
  m.status === "failed"
  || (m.status === "blocked" && m.status_detail !== CANCELLED)
  || (m.status === "queued" && (!m.status_detail || m.status_detail.startsWith("Agendado")));

/**
 * Único ponto de envio. Só quem reivindica a linha envia, então repetir nunca duplica.
 * Envio real exige ALLOW_LIVE_SEND=true e conexão conectada; senão simula.
 * A autorização do operador é conferida por quem chama (requireContext).
 */
export async function dispatch(admin: SupabaseClient, workspaceId: string, messageId: string): Promise<Message> {
  const load = async () =>
    must(await admin.from("messages").select(COLS).eq("workspace_id", workspaceId).eq("id", messageId).single()) as Message;
  const msg = await load();
  if (!claimable(msg)) return msg;
  const claim = admin.from("messages").update({ status: "queued", status_detail: SENDING, provider_message_id: null })
    .eq("workspace_id", workspaceId).eq("id", messageId).eq("status", msg.status);
  const claimed = must(await (msg.status_detail === null ? claim.is("status_detail", null) : claim.eq("status_detail", msg.status_detail)).select("id"));
  if (!claimed?.length) return load();

  const finish = async (patch: Record<string, unknown>) => {
    must(await admin.from("messages").update(patch).eq("workspace_id", workspaceId).eq("id", messageId));
    return load();
  };
  const block = (reason: string) => finish({ status: "blocked", status_detail: reason });
  // Sem conseguir ler a pausa nada sai, mas é falha (o job repete), não bloqueio que o encerraria.
  const halt = (reason: string) => (reason === UNREADABLE ? finish({ status: "failed", status_detail: reason }) : block(reason));

  let request: { token: string; phoneNumberId: string; payload: Record<string, unknown> };
  try {
    const conversation = must(await admin.from("conversations").select("contact_id, phone, opportunity_id")
      .eq("workspace_id", workspaceId).eq("id", msg.conversation_id).single())!;
    if (!conversation.contact_id) return await block("Conversa sem contato associado.");
    if (String(conversation.phone).startsWith("web:")) return await block("Conversa do webchat: responda pela tela do webchat.");
    if (!isWhatsApp(conversation.phone)) return await block("Conversa de e-mail: responda pela sua caixa de e-mail.");
    if (String(conversation.phone).startsWith("bsuid:")) return await block("Usuário sem telefone visível: responda pelo aplicativo.");
    const stopped = await emergencyReason(admin, workspaceId, "whatsapp");
    if (stopped) return await halt(stopped);
    const spec = msg.media?.send ?? {};
    const template = msg.template_id
      ? (must(await admin.from("message_templates").select(TEMPLATE_COLS)
          .eq("workspace_id", workspaceId).eq("id", msg.template_id).maybeSingle()) as Template | null)
      : null;
    if (msg.template_id && !template) return await block("Modelo removido.");
    const eligibility = () => checkEligibility(admin, workspaceId, {
      contactId: conversation.contact_id!, template, automated: !!spec.automated, marketing: !!spec.marketing,
      fromHour: spec.fromHour, toHour: spec.toHour, excludeMessageId: messageId,
    });
    const refusal = await eligibility();
    if (refusal) return await block(refusal.reason);

    const connection = await getConnection(admin, workspaceId);
    const token = flag("ALLOW_LIVE_SEND") && connection?.status === "connected" ? await getToken(admin, connection.id) : null;

    // Fiscal independente: vale também para o envio simulado.
    const automated = !!spec.automated || /^(auto|seq|proposal):/.test(msg.idempotency_key ?? "");
    const quality = await preflight(admin, workspaceId, {
      channel: "whatsapp", origin: automated ? "automated" : "human", subjectId: messageId, to: String(conversation.phone),
      // Modelo da Meta: o texto enviado é o do modelo com os parâmetros, já em body.
      text: msg.body ?? "", idempotencyKey: msg.idempotency_key, conversationId: msg.conversation_id,
      opportunityId: conversation.opportunity_id as string | null,
      approvedTexts: template?.internal_approved_at ? [template.body] : [],
      // A IA só revê o que vai sair de verdade e não é modelo já aprovado (pela empresa ou pela Meta).
      review: token && !template?.internal_approved_at && template?.kind !== "provider_template" ? messageReview(workspaceId) : undefined,
    });
    if (!quality.allowed) return await block(quality.reason);
    // A revisão demora: um descadastro pode ter chegado enquanto isso.
    const changed = quality.reviewed ? await eligibility() : null;
    if (changed) return await block(changed.reason);

    if (!token || !connection) return await finish({ status: "recorded", status_detail: SIMULATED });

    const file = msg.media?.file;
    if (file?.id.startsWith("sim:")) return await block("Anexo registrado em simulação: anexe o arquivo novamente.");
    const content = template?.kind === "provider_template"
      ? {
          type: "template",
          template: {
            name: template.name, language: { code: template.language },
            ...(spec.params?.length ? { components: [{ type: "body", parameters: spec.params.map((text) => ({ type: "text", text })) }] } : {}),
          },
        }
      : file
        ? { type: file.kind, [file.kind]: { id: file.id, ...(msg.body ? { caption: msg.body } : {}), ...(file.kind === "document" ? { filename: file.filename } : {}) } }
        : { type: "text", text: { body: msg.body } };
    request = {
      token, phoneNumberId: connection.external_account_id,
      payload: { messaging_product: "whatsapp", recipient_type: "individual", to: `+${conversation.phone}`, ...content },
    };
  } catch (e) {
    // Nada saiu ainda: pode ser repetido.
    await finish({ status: "failed", status_detail: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
    throw e;
  }

  // A contagem da elegibilidade olha a criação da mensagem; a vaga vale pela hora da saída (janela de 24 h).
  let slot: string | null;
  try {
    slot = await reserveSlot(admin, "wa_day", workspaceId, await dailyLimit(admin, workspaceId),
      { ws: workspaceId, now: new Date(), windowMs: 86_400_000, payload: { message_id: messageId } });
  } catch (e) {
    await finish({ status: "failed", status_detail: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
    throw e;
  }
  if (!slot) return block("Limite diário de envios atingido.");
  // Última conferência, logo antes da chamada: a emergência pode ter sido ligada depois do início.
  const stopped = await emergencyReason(admin, workspaceId, "whatsapp");
  if (stopped) {
    await release(admin, "wa_day", slot);
    return halt(stopped);
  }

  let providerId: string;
  try {
    const r = await graph<{ messages?: { id?: string }[] }>(request.token, `${request.phoneNumberId}/messages`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request.payload),
    });
    if (!r.messages?.[0]?.id) throw new MetaError("Resposta sem identificador.", false);
    providerId = r.messages[0].id;
  } catch (e) {
    if (e instanceof MetaError && e.definitive) {
      await release(admin, "wa_day", slot);
      return finish({ status: "failed", status_detail: e.message });
    }
    return finish({ status: "queued", status_detail: UNKNOWN });
  }
  return finish({ status: "accepted", status_detail: null, provider_message_id: providerId });
}
