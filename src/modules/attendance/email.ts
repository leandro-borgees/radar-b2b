/**
 * Resposta de e-mail no mesmo núcleo de conversas do WhatsApp e do webchat. Só chega aqui o que o
 * webhook assinado ligou a uma mensagem enviada por nós. O texto é dado externo: é guardado e
 * mostrado como texto; a única ação automática tirada dele é parar de enviar (opt-out).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReceivedMail } from "@/modules/cadence/provider";
import { optOut } from "@/modules/cadence/service";
import { suppress } from "@/modules/contacts/suppression";
import { must } from "@/modules/whatsapp/context";
import { findOrCreateConversation, mailPhone } from "@/modules/whatsapp/conversations";
import { isOptOut } from "@/modules/whatsapp/eligibility";

/** Só o que a pessoa escreveu agora: sem a citação (que carrega o nosso rodapé de descadastro). */
export function replyText(text: string) {
  const out: string[] = [];
  for (const line of text.replace(/\r/g, "").split("\n")) {
    if (/^\s*(-{2,}\s*(original message|mensagem original|forwarded)|(em|on)\s.{6,}(escreveu|wrote)\s*:|(de|from)\s*:\s.*@|_{10,}|-- ?$)/i.test(line)) break;
    // "Em <data>, Fulano" quebrado em duas linhas antes do "escreveu:".
    if (/(escreveu|wrote)\s*:\s*$/i.test(line)) { if (/^\s*(em|on)\s/i.test(out.at(-1) ?? "")) out.pop(); break; }
    if (/^\s*>/.test(line) || /\/api\/public\/unsubscribe|para não receber mais e-mails/i.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 4000);
}

const ASKS = /descadastr|unsubscribe|nao (quero|desejo|gostaria de) (mais )?receber|(remova|retire|tire|exclua)\w* (o )?(meu|este|me\b)[^.]{0,40}(lista|e ?mail|contato|cadastro)|(pare|parem) de (me )?(enviar|mandar|escrever)|nao (me )?(envie|mande|enviem|mandem) mais/;

/** Na dúvida suprime: deixar de escrever custa menos que insistir com quem pediu para sair. */
export function asksOptOut(text: string, subject = "") {
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/-/g, " ");
  return ASKS.test(fold(text)) || isOptOut(subject.replace(/^\s*((re|res|fwd|enc)\s*:\s*)+/i, ""))
    || text.split("\n").slice(0, 3).some((line) => isOptOut(line));
}

const address = (value: string) => (/<([^<>\s]+@[^<>\s]+)>/.exec(value)?.[1] ?? value).trim().toLowerCase();

type Sent = { id: string; workspace_id: string; opportunity_id: string; contact_id: string | null; context: Record<string, unknown> };
type Event = { emailId: string | null; from: string };

export async function ingestReply(db: SupabaseClient, m: Sent, e: Event, read: ((id: string) => Promise<ReceivedMail>) | null, now: Date) {
  const ws = m.workspace_id;
  const key = `mail:in:${e.emailId ?? m.id}`;
  const known = must(await db.from("messages").select("id").eq("workspace_id", ws).eq("idempotency_key", key).maybeSingle());
  if (known) return { optedOut: false };

  const mail = read && e.emailId ? await read(e.emailId) : null;
  // Falha passageira: o webhook responde erro e o provedor reentrega.
  if (mail && !mail.ok && mail.retry) throw new Error(`Resposta ainda não lida: ${mail.error}`);
  const to = String(m.context.to ?? "").trim().toLowerCase();
  const from = address((mail?.ok && mail.from) || e.from).slice(0, 320);
  const text = mail?.ok ? replyText(mail.text) : "";

  const optedOut = !!mail?.ok && asksOptOut(text, mail.subject);
  if (optedOut) {
    const reason = "Pediu para sair ao responder um e-mail";
    for (const value of new Set([to, from])) if (value.includes("@")) await suppress(db, ws, "email", value, reason);
    if (m.contact_id) await optOut(db, ws, m.contact_id, reason);
  }

  // A conversa é do endereço para o qual escrevemos; o remetente declarado não é confiável para isso.
  const conv = await findOrCreateConversation(db, ws, { phone: mailPhone(to || from), contactId: m.contact_id });
  const saved = await db.from("messages").insert({
    workspace_id: ws, conversation_id: conv.id, direction: "in", status: "received", idempotency_key: key,
    body: text || (mail?.ok ? "(resposta sem texto)" : "(texto não disponível pela API: leia na caixa de e-mail)"),
    // Remetente fica em "media", que a anonimização e o expurgo já apagam.
    media: { email_from: from }, status_detail: mail && !mail.ok ? `E-mail recebido; leitura falhou (${mail.error})` : "E-mail recebido",
    created_at: now.toISOString(),
  });
  if (saved.error && saved.error.code !== "23505") throw new Error(saved.error.message);
  must(await db.from("conversations").update({
    opportunity_id: m.opportunity_id, status: "needs_human", last_inbound_at: now.toISOString(), referral: { channel: "email" },
  }).eq("workspace_id", ws).eq("id", conv.id));
  return { optedOut };
}
