import type { SupabaseClient } from "@supabase/supabase-js";
import { upsertContact } from "@/modules/crm/service";
import { must } from "./context";
import { findOrCreateConversation, phoneVariants } from "./conversations";
import { isOptOut } from "./eligibility";
import { CANCELLED } from "./send";
import { stopSequences, startSequence } from "./sequences";
import { itemKey, nextStatus, type InboundMessage, type PreferenceEvent, type StatusEvent, type WebhookItem } from "./webhook";

type Conn = { id: string; workspace_id: string };

async function markProcessed(admin: SupabaseClient, key: string) {
  must(await admin.from("webhook_events").update({ processed_at: new Date().toISOString() }).eq("provider", "whatsapp").eq("dedupe_key", key));
}

/**
 * Processa itens já autenticados. O workspace vem da conexão (phone_number_id).
 * Reentregas são ignoradas; um item que falhou antes é reprocessado.
 */
export async function ingest(admin: SupabaseClient, items: WebhookItem[]) {
  for (const item of items) {
    const conn = must(await admin.from("connections").select("id, workspace_id, status")
      .eq("provider", "whatsapp").eq("external_account_id", item.phoneNumberId).maybeSingle());
    if (!conn || conn.status !== "connected") continue;
    const key = itemKey(item);
    const { error } = await admin.from("webhook_events").insert({ provider: "whatsapp", dedupe_key: key, workspace_id: conn.workspace_id, payload: item });
    if (error) {
      if (error.code !== "23505") throw new Error(error.message);
      const seen = must(await admin.from("webhook_events").select("processed_at").eq("provider", "whatsapp").eq("dedupe_key", key).single());
      if (seen?.processed_at) continue;
    }
    const complete = item.type === "message" ? await inboundMessage(admin, conn as Conn, item)
      : item.type === "status" ? await applyStatus(admin, conn.workspace_id as string, item)
      : await preference(admin, conn as Conn, item);
    if (complete) await markProcessed(admin, key);
  }
}

/** false = o envio ainda não gravou o id da mensagem; replayStatuses reaplica depois. */
export async function applyStatus(admin: SupabaseClient, workspaceId: string, s: StatusEvent): Promise<boolean> {
  const msg = must(await admin.from("messages").select("id, status").eq("workspace_id", workspaceId).eq("provider_message_id", s.id).maybeSingle());
  if (!msg) return false;
  const next = nextStatus(msg.status as string, s.status);
  if (next) {
    must(await admin.from("messages").update({ status: next, status_detail: s.detail })
      .eq("workspace_id", workspaceId).eq("id", msg.id).eq("status", msg.status));
  }
  return true;
}

/** Aplica status que chegaram antes de o id do envio ser gravado. */
export async function replayStatuses(admin: SupabaseClient, workspaceId: string, messageId: string) {
  const msg = must(await admin.from("messages").select("provider_message_id").eq("workspace_id", workspaceId).eq("id", messageId).maybeSingle());
  if (!msg?.provider_message_id) return;
  const keys = ["sent", "delivered", "read", "played", "failed"].map((s) => `st:${msg.provider_message_id}:${s}`);
  const events = must(await admin.from("webhook_events").select("payload, dedupe_key").eq("provider", "whatsapp")
    .eq("workspace_id", workspaceId).in("dedupe_key", keys).is("processed_at", null)) ?? [];
  for (const key of keys) {
    const e = events.find((x) => x.dedupe_key === key);
    if (e && await applyStatus(admin, workspaceId, e.payload as StatusEvent)) await markProcessed(admin, key);
  }
}

async function findContact(admin: SupabaseClient, workspaceId: string, phone: string) {
  return must(await admin.from("contacts").select("id, whatsapp_permission").eq("workspace_id", workspaceId)
    .in("phone", phoneVariants(phone)).limit(1))?.[0] as { id: string; whatsapp_permission: string } | undefined;
}

async function inboundMessage(admin: SupabaseClient, conn: Conn, m: InboundMessage) {
  const ws = conn.workspace_id;
  const contactId = (await findContact(admin, ws, m.from))?.id
    ?? (await upsertContact(admin, ws, { name: m.name ?? m.from, phone: m.from, source: "whatsapp" })).id;
  const conversation = await findOrCreateConversation(admin, ws, { phone: m.from, contactId, connectionId: conn.id });
  const who = conversation.contact_id ?? contactId;

  const { error } = await admin.from("messages").insert({
    workspace_id: ws, conversation_id: conversation.id, direction: "in", status: "received",
    body: m.text, media: m.media, provider_message_id: m.id, created_at: m.at,
  });
  if (error && error.code !== "23505") throw new Error(error.message);

  // Daqui para baixo tudo é repetível: reprocessar não muda o resultado.
  const patch: Record<string, unknown> = { connection_id: conn.id };
  if (!conversation.last_inbound_at || Date.parse(conversation.last_inbound_at) < Date.parse(m.at)) patch.last_inbound_at = m.at;
  if (!conversation.contact_id) patch.contact_id = contactId;
  if (conversation.status === "closed") patch.status = "open";
  if (m.referral) patch.referral = m.referral;

  let opportunityId = conversation.opportunity_id;
  const ref = m.text?.match(/\b[0-9a-f]{32}\b/i)?.[0]?.toLowerCase();
  if (ref) {
    // Só vale referência do mesmo workspace.
    const quote = must(await admin.from("quote_requests").select("id, opportunity_id, conversation_at")
      .eq("workspace_id", ws).eq("public_ref", ref).maybeSingle());
    if (quote) {
      if (!quote.conversation_at) must(await admin.from("quote_requests").update({ conversation_at: m.at }).eq("workspace_id", ws).eq("id", quote.id));
      if (quote.opportunity_id) opportunityId = quote.opportunity_id as string;
      // O próprio número escreveu citando o pedido: agora a confirmação automática é segura.
      if (!quote.conversation_at) await startSequence(admin, ws, {
        contactId: who, opportunityId: (quote.opportunity_id as string | null) ?? undefined,
        automationKind: "briefing_ack", dedupeKey: `briefing:${quote.id}`,
      });
    }
  }
  if (!opportunityId) {
    const stages = must(await admin.from("funnel_stages").select("id").eq("workspace_id", ws).eq("kind", "open")) ?? [];
    const open = must(await admin.from("opportunities").select("id").eq("workspace_id", ws).eq("contact_id", who)
      .in("stage_id", stages.map((s) => s.id)).order("created_at", { ascending: false }).limit(1));
    opportunityId = (open?.[0]?.id as string | undefined) ?? null;
  }
  if (opportunityId !== conversation.opportunity_id) patch.opportunity_id = opportunityId;
  must(await admin.from("conversations").update(patch).eq("workspace_id", ws).eq("id", conversation.id));

  if (isOptOut(m.text)) {
    must(await admin.from("contacts").update({
      whatsapp_permission: "opted_out", permission_source: "Mensagem do contato no WhatsApp",
      // Sempre depois da própria mensagem de saída.
      permission_at: new Date(Math.max(Date.now(), Date.parse(m.at) + 1000)).toISOString(),
    }).eq("workspace_id", ws).eq("id", who));
    must(await admin.from("messages").update({ status: "blocked", status_detail: CANCELLED })
      .eq("workspace_id", ws).eq("conversation_id", conversation.id).eq("status", "queued").like("status_detail", "Agendado%"));
    await stopSequences(admin, ws, { contactId: who }, "Contato pediu para sair");
  } else {
    await stopSequences(admin, ws, { contactId: who }, "Contato respondeu");
  }
  return true;
}

async function preference(admin: SupabaseClient, conn: Conn, p: PreferenceEvent) {
  const contact = await findContact(admin, conn.workspace_id, p.from);
  if (contact && p.value === "stop") {
    // O schema não tem recusa só de marketing: rebaixa para transacional.
    if (contact.whatsapp_permission === "marketing") {
      must(await admin.from("contacts").update({
        whatsapp_permission: "transactional", permission_source: "Recusa de marketing informada pela Meta", permission_at: p.at,
      }).eq("workspace_id", conn.workspace_id).eq("id", contact.id));
    }
    await stopSequences(admin, conn.workspace_id, { contactId: contact.id }, "Recusou marketing");
  }
  return true;
}
