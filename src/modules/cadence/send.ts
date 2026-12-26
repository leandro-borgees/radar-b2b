/**
 * Envio de e-mail, retorno do provedor e descadastro. Só com cliente admin (o banco recusa 'sent' de usuário).
 * Situações sem coluna nova: status existente + context.delivery / delivered_at / simulated_at / scheduled_at.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { appUrl, flag } from "@/lib/env";
import { today } from "@/lib/format";
import { release, reserve, reserveSlot } from "@/lib/reserve";
import { fetchAll } from "@/modules/reports/fetch";
import { emergencyReason } from "@/modules/maintenance/emergency";
import { preflight, type Reviewer } from "@/modules/quality/preflight";
import { messageReview } from "@/modules/quality/semantic";
import { stopSequences } from "@/modules/whatsapp/sequences";
import { startEmailFollowUp } from "@/modules/sales/proposal-followup";
import { suppress } from "@/modules/contacts/suppression";
import { zonedToIso, isoToZoned } from "@/modules/crm/util";
import { isBusinessDay, type Calendar } from "@/modules/scoring/sla";
import { must } from "./context";
import { ingestReply } from "@/modules/attendance/email";
import { fetchReceived, resend, type EmailProvider, type MailEvent, type ReceivedMail } from "./provider";
import { draftBlock, optOut, registerContact, stopEnrollments, type Draft } from "./service";
import { loadEmailSettings, type EmailSettings } from "./settings";

/** null = sem envio real (simulado). Exige a trava geral, a chave e um endereço público https. */
export function liveProvider(): EmailProvider | null {
  const key = process.env.RESEND_API_KEY;
  return flag("ALLOW_LIVE_SEND") && key && process.env.APP_ENCRYPTION_KEY && appUrl().startsWith("https://") ? resend(key) : null;
}

/** Leitura da resposta recebida. Não envia nada: não depende de ALLOW_LIVE_SEND. */
export type MailReader = ((id: string) => Promise<ReceivedMail>) | null;
export const liveReader = (): MailReader => {
  const key = process.env.RESEND_API_KEY;
  return key ? (id) => fetchReceived(key, id) : null;
};

export type Delivery = "prepared" | "scheduled" | "simulated" | "sent" | "delivered" | "failed" | "uncertain"
  | "bounced" | "replied" | "unsubscribed" | "manual" | "discarded";
export const DELIVERY_LABEL: Record<Delivery, string> = {
  prepared: "Preparado", scheduled: "Agendado", simulated: "Simulado (nada saiu)", sent: "Enviado", delivered: "Entregue",
  failed: "Falhou", uncertain: "Incerto (conferir no provedor)", bounced: "Devolvido", replied: "Respondido",
  unsubscribed: "Descadastrado", manual: "Feito manualmente", discarded: "Descartado",
};
export function deliveryStatus(m: { status: string; context?: Record<string, unknown> | null }): Delivery {
  const c = m.context ?? {};
  if (c.unsubscribed_at) return "unsubscribed";
  if (m.status === "draft") return c.scheduled_at ? "scheduled" : c.simulated_at ? "simulated" : "prepared";
  if (m.status === "sent") return c.delivered_at ? "delivered" : "sent";
  if (m.status === "failed") return c.delivery === "uncertain" ? "uncertain" : "failed";
  if (m.status === "done_manual") return "manual";
  if (m.status === "replied" || m.status === "bounced" || m.status === "simulated") return m.status;
  return "discarded";
}

const secret = () => Buffer.from(process.env.APP_ENCRYPTION_KEY ?? "", "base64");
const sign = (v: string) => createHmac("sha256", secret()).update(`unsubscribe:${v}`).digest("base64url");
export const unsubscribeToken = (ws: string, contactId: string, messageId: string) => {
  const v = `${ws}.${contactId}.${messageId}`;
  return `${v}.${sign(v)}`;
};
export function readToken(token: string) {
  const [ws, contactId, messageId, mac = ""] = token.split(".");
  if (!secret().length || !ws || !contactId || !messageId) return null;
  const expected = Buffer.from(sign(`${ws}.${contactId}.${messageId}`)), got = Buffer.from(mac);
  return got.length === expected.length && timingSafeEqual(got, expected) ? { ws, contactId, messageId } : null;
}

export async function unsubscribe(db: SupabaseClient, token: string, now = new Date()) {
  const t = readToken(token);
  if (!t) return false;
  const found = must(await db.from("contacts").select("id").eq("workspace_id", t.ws).eq("id", t.contactId).maybeSingle());
  if (!found) return false;
  const m = must(await db.from("outreach_messages").select("context").eq("workspace_id", t.ws).eq("id", t.messageId).maybeSingle()) as
    { context: Record<string, unknown> } | null;
  // O endereço que recebeu o e-mail fica suprimido mesmo que o cadastro tenha mudado.
  if (typeof m?.context.to === "string") await suppress(db, t.ws, "email", m.context.to, "Descadastro pelo link do e-mail");
  await optOut(db, t.ws, t.contactId, "Descadastro pelo link do e-mail");
  if (m) must(await db.from("outreach_messages").update({ context: { ...m.context, unsubscribed_at: now.toISOString() } }).eq("workspace_id", t.ws).eq("id", t.messageId));
  return true;
}

/** Dentro da janela de envio, em dia útil, no fuso da operação. */
export function withinHours(s: EmailSettings, calendar: Calendar, timeZone: string, now: Date) {
  const local = isoToZoned(now.toISOString(), timeZone), h = Number(local.slice(11, 13));
  return isBusinessDay(local.slice(0, 10), calendar) && h >= s.startHour && h < s.endHour;
}

export type SendOutcome = { status: "sent" | "simulated" | "blocked" | "deferred" | "failed" | "uncertain"; reason?: string };

export async function sendDraft(db: SupabaseClient, ws: string, messageId: string,
  o: { provider?: EmailProvider | null; now?: Date; auto?: boolean; review?: Reviewer } = {}): Promise<SendOutcome> {
  const no = (reason: string): SendOutcome => ({ status: "blocked", reason });
  const later = (reason: string): SendOutcome => ({ status: "deferred", reason });
  const now = o.now ?? new Date();
  const provider = o.provider === undefined ? liveProvider() : o.provider;

  const workspace = must(await db.from("workspaces").select("name,timezone").eq("id", ws).single()) as { name: string; timezone: string };
  const paused = must(await db.from("radar_settings").select("automations_paused").eq("workspace_id", ws).maybeSingle()) as { automations_paused: boolean } | null;
  const { email: s, calendar } = await loadEmailSettings(db, ws);
  if (s.mode === "off") return no("Envio de e-mail desligado nesta operação.");
  // Voltar para "manual" revoga também o que o automático já tinha na fila.
  if (o.auto && s.mode !== "auto") return no("Envio automático desligado.");
  if (paused?.automations_paused) return later("Automações pausadas.");
  const emergency = await emergencyReason(db, ws, "email");
  if (emergency) return later(emergency);
  if (!s.fromEmail || !s.footer.trim()) return no("Configure o remetente e a identificação do rodapé.");

  const m = must(await db.from("outreach_messages").select("id,enrollment_id,opportunity_id,contact_id,channel,status,subject,body,context,idempotency_key")
    .eq("workspace_id", ws).eq("id", messageId).maybeSingle()) as (Draft & { subject: string | null; body: string }) | null;
  if (!m || m.status !== "draft" || m.channel !== "email") return no("Rascunho de e-mail não encontrado ou já tratado.");
  const check = await draftBlock(db, ws, m, { provider, now });
  if (check.block !== null) return no(check.block);
  const { contact, purpose } = check;
  const to = contact.email!.trim().toLowerCase();
  // Contas de adiamento antes do fiscal: a IA (paga) só revê o que de fato está para sair.
  const dayStart = zonedToIso(`${today(workspace.timezone, now)}T00:00`, workspace.timezone)!;
  // Contagem do histórico primeiro; quem garante o teto sob concorrência é a reserva logo antes do envio.
  const recent = must(await db.from("outreach_messages").select("context,occurred_at").eq("workspace_id", ws).eq("channel", "email")
    .gte("occurred_at", new Date(Math.min(Date.parse(dayStart), now.getTime() - 86_400_000)).toISOString())
    .in("status", ["sent", "replied", "bounced", "failed"]).limit(1000)) as { context: { to?: string }; occurred_at: string }[];
  const provided = recent.filter((r) => r.context?.to);
  const wait = !withinHours(s, calendar, workspace.timezone, now) ? "Fora do horário de envio."
    : provided.filter((r) => Date.parse(r.occurred_at) >= Date.parse(dayStart)).length >= s.dailyLimit ? "Limite diário atingido."
    : provided.some((r) => r.context.to === to && now.getTime() - Date.parse(r.occurred_at) < 86_400_000)
      ? "Este endereço já recebeu um e-mail nas últimas 24 horas." : null;
  const quality = await preflight(db, ws, {
    channel: "email", origin: o.auto ? "automated" : "human", subjectId: m.id, to, text: `${m.subject ?? ""}\n${m.body}`.trim(),
    opportunityId: m.opportunity_id, contactId: contact.id, repeatText: m.body, idempotencyKey: m.idempotency_key, now,
    review: provider && !wait ? o.review ?? messageReview(ws) : undefined,
  });
  if (!quality.allowed) return no(quality.reason);
  if (wait) return later(wait);

  if (!provider) {
    // Continua rascunho: simulação não consome a mensagem nem conta como envio.
    must(await db.from("outreach_messages").update({ context: { ...m.context, simulated_at: now.toISOString() } })
      .eq("workspace_id", ws).eq("id", m.id).eq("status", "draft"));
    return { status: "simulated" };
  }

  const address = `${ws}:${sha256(to)}`;
  if (!await reserve(db, "email_to", address, { ws, now, windowMs: 86_400_000 })) return later("Este endereço já recebeu um e-mail nas últimas 24 horas.");
  const slot = await reserveSlot(db, "email_day", `${ws}:${today(workspace.timezone, now)}`, s.dailyLimit, { ws, now, payload: { message_id: m.id } });
  const free = async () => { await release(db, "email_to", address); if (slot) await release(db, "email_day", slot); };
  if (!slot) {
    await free();
    return later("Limite diário atingido.");
  }

  // Reserva antes de chamar: se o processo cair no meio, fica "incerto" e nunca é reenviado sozinho.
  const context = { ...m.context, to, purpose, provider: provider.name, delivery: "uncertain" };
  const claimed = must(await db.from("outreach_messages").update({ status: "failed", occurred_at: now.toISOString(), result: "Enviando", context })
    .eq("workspace_id", ws).eq("id", m.id).eq("status", "draft").select("subject,body")) as { subject: string | null; body: string }[];
  if (!claimed.length) {
    await free();
    return no("Rascunho já tratado.");
  }
  // Editado depois da conferência: o texto lido não é mais o do rascunho, e nada sai.
  if (claimed[0].body !== m.body || claimed[0].subject !== m.subject) {
    must(await db.from("outreach_messages").update({ status: "draft", occurred_at: null, result: null, context: m.context })
      .eq("workspace_id", ws).eq("id", m.id).eq("status", "failed"));
    await free();
    return later("O texto do rascunho mudou durante o envio.");
  }

  // Última conferência, logo antes da chamada: devolve o rascunho intacto e libera as vagas.
  const stopped = await emergencyReason(db, ws, "email");
  if (stopped) {
    must(await db.from("outreach_messages").update({ status: "draft", occurred_at: null, result: null, context: m.context })
      .eq("workspace_id", ws).eq("id", m.id).eq("status", "failed"));
    await free();
    return later(stopped);
  }

  const link = `${appUrl()}/api/public/unsubscribe?t=${unsubscribeToken(ws, contact.id, m.id)}`;
  const [local, domain] = s.replyTo.split("@");
  const r = await provider.send({
    from: s.fromName ? `${s.fromName.replace(/[<>"\r\n]/g, "")} <${s.fromEmail}>` : s.fromEmail,
    to, subject: m.subject || "Brindes personalizados",
    replyTo: !s.replyTo ? undefined : s.inbound ? `${local}+${m.id}@${domain}` : s.replyTo,
    text: `${m.body}\n\n--\n${s.footer.trim()}\nPara não receber mais e-mails: ${link}`,
    headers: { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    tags: [{ name: "outreach_id", value: m.id }],
    idempotencyKey: `outreach-${m.id}`,
  });
  const update = (v: Record<string, unknown>) => db.from("outreach_messages").update(v).eq("workspace_id", ws).eq("id", m.id).eq("status", "failed");
  if (!r.ok && r.kind === "rate_limited") {
    must(await update({ status: "draft", occurred_at: null, result: null, context: m.context }));
    await free();
    return later("O provedor pediu para aguardar.");
  }
  if (!r.ok) {
    const delivery = r.kind === "rejected" ? "failed" : "uncertain";
    must(await update({ result: r.error, context: { ...context, delivery } }));
    return { status: delivery, reason: r.error };
  }
  must(await update({ status: "sent", result: null, context: { ...context, delivery: "sent", provider_id: r.id } }));
  if (m.idempotency_key) must(await db.from("tasks").update({ done_at: now.toISOString() }).eq("workspace_id", ws).eq("dedupe_key", m.idempotency_key));
  await registerContact(db, ws, m.opportunity_id, `E-mail enviado para ${contact.name}: ${m.subject ?? ""}`.slice(0, 500), now);
  // Proposta que saiu (no automático ou por uma pessoa) começa a ser acompanhada; falha aqui não desfaz o envio.
  const versionId = !m.enrollment_id && m.context?.purpose === "proposal" ? m.context.quote_version_id : null;
  if (typeof versionId === "string") {
    await startEmailFollowUp(db, ws, { opportunityId: m.opportunity_id, contactId: contact.id, versionId, now })
      .catch((e: Error) => console.error("acompanhamento da proposta", e.message));
  }
  return { status: "sent" };
}

/** Modo automático: só passos de cadência. Rascunho avulso (inclusive de IA) sempre espera uma pessoa. */
export async function sendDue(db: SupabaseClient, ws: string, o: { provider?: EmailProvider | null; now?: Date; max?: number } = {}) {
  const stats = { sent: 0, simulated: 0, blocked: 0, deferred: 0, failed: 0, uncertain: 0 };
  const now = o.now ?? new Date();
  const { email, calendar } = await loadEmailSettings(db, ws);
  const workspace = must(await db.from("workspaces").select("timezone").eq("id", ws).single()) as { timezone: string };
  if (email.mode !== "auto" || !withinHours(email, calendar, workspace.timezone, now)) return stats;
  const provider = o.provider === undefined ? liveProvider() : o.provider;
  // Sem captura de respostas, o seguimento automático poderia insistir com quem já respondeu.
  if (provider && !email.inbound) return stats;
  const drafts = await fetchAll<{ id: string; context: { simulated_at?: string } }>((a, b) => {
    const q = db.from("outreach_messages").select("id,context").eq("workspace_id", ws).eq("channel", "email")
      .eq("status", "draft").not("enrollment_id", "is", null);
    return (email.autoSince ? q.gte("created_at", email.autoSince) : q).order("created_at").order("id").range(a, b);
  });
  let tried = 0;
  for (const d of drafts) {
    if (tried >= (o.max ?? 10)) break;
    if (!provider && d.context?.simulated_at) continue;
    const r = await sendDraft(db, ws, d.id, { provider, now, auto: true });
    stats[r.status]++;
    if (r.status !== "blocked" && r.status !== "deferred") tried++;
  }
  return stats;
}

type Sent = { id: string; workspace_id: string; opportunity_id: string; contact_id: string | null; status: string; context: Record<string, unknown>; idempotency_key: string | null };
const SENT = "id,workspace_id,opportunity_id,contact_id,status,context,idempotency_key";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function findSent(db: SupabaseClient, e: MailEvent): Promise<Sent | null> {
  // Resposta: o identificador vem no endereço "caixa+<id>@dominio".
  const plus = e.to.map((a) => /\+([0-9a-f-]{36})@/i.exec(a)?.[1]).find(Boolean);
  const id = e.type === "received" ? plus : e.outreachId;
  if (!id || !UUID.test(id)) return null;
  const m = must(await db.from("outreach_messages").select(SENT).eq("id", id).maybeSingle()) as Sent | null;
  if (!m?.context.provider) return null;
  if (e.type !== "received") return e.emailId && m.context.provider_id && m.context.provider_id !== e.emailId ? null : m;
  // A caixa de resposta precisa ser a da própria operação.
  const { email } = await loadEmailSettings(db, m.workspace_id);
  const domain = email.replyTo.split("@")[1]?.toLowerCase();
  return domain && e.to.some((a) => a.toLowerCase().endsWith(`+${id.toLowerCase()}@${domain}`)) ? m : null;
}

/** Aplica um evento já verificado. Repetir ou chegar fora de ordem não rebaixa a situação. */
export async function applyEvent(db: SupabaseClient, e: MailEvent, now = new Date(), read: MailReader = liveReader()) {
  if (e.type === "ignored") return false;
  const m = await findSent(db, e);
  if (!m) return false;
  const ws = m.workspace_id, to = String(m.context.to ?? "");
  const save = async (v: Record<string, unknown>, context: Record<string, unknown> = {}) =>
    must(await db.from("outreach_messages").update({ ...v, context: { ...m.context, ...context } }).eq("workspace_id", ws).eq("id", m.id));
  const stop = async (reason: string) => {
    await stopEnrollments(db, ws, { opportunityId: m.opportunity_id }, reason);
    if (m.contact_id) await stopEnrollments(db, ws, { contactId: m.contact_id }, reason);
  };

  if (e.type === "delivered") {
    if (m.status === "sent" || m.status === "failed") {
      await save({ status: "sent", result: null }, { delivered_at: now.toISOString(), delivery: "sent" });
      // Era "incerto": agora há prova de envio, então o passo conta como contato.
      if (m.status === "failed") {
        if (m.idempotency_key) must(await db.from("tasks").update({ done_at: now.toISOString() }).eq("workspace_id", ws).eq("dedupe_key", m.idempotency_key));
        await registerContact(db, ws, m.opportunity_id, "E-mail entregue (confirmado pelo provedor)", now);
      }
    }
  } else if (e.type === "failed") {
    if (m.status === "sent" || m.status === "failed") await save({ status: "failed" }, { delivery: "failed" });
    await stop("Falha no envio do e-mail");
  } else if (e.type === "bounced") {
    if (!e.permanent) return true;
    if (to) await suppress(db, ws, "email", to, "E-mail devolvido definitivamente");
    if (m.status !== "replied") await save({ status: "bounced" });
    await stop("E-mail devolvido");
  } else if (e.type === "complained") {
    if (to) await suppress(db, ws, "email", to, "Reclamação de spam");
    if (m.contact_id) await optOut(db, ws, m.contact_id, "Reclamação de spam");
    await save({}, { unsubscribed_at: now.toISOString() });
    await stop("Reclamação de spam");
    await stopSequences(db, ws, { opportunityId: m.opportunity_id, contactId: m.contact_id ?? undefined }, "Reclamação de spam");
  } else {
    // A cadência para antes de qualquer leitura: falha ao baixar o texto não mantém o envio de pé.
    const context = { ...m.context, replied_at: m.context.replied_at ?? now.toISOString() };
    if (m.status !== "replied") {
      await save({ status: "replied" }, context);
      await stop("Houve resposta");
      await stopSequences(db, ws, { opportunityId: m.opportunity_id, contactId: m.contact_id ?? undefined }, "Contato respondeu");
      must(await db.from("activities").insert({ workspace_id: ws, opportunity_id: m.opportunity_id, kind: "return_manual",
        body: "Resposta recebida por e-mail.", occurred_at: now.toISOString() }));
    }
    // Cada resposta (inclusive a segunda) entra na conversa; repetir o evento não duplica.
    const { optedOut } = await ingestReply(db, m, e, read, now);
    if (optedOut) await save({ status: "replied" }, { ...context, unsubscribed_at: now.toISOString() });
  }
  return true;
}

/** Idempotente por svix-id em webhook_events: só conta como processado depois de aplicado. */
export async function receiveEvent(db: SupabaseClient, eventId: string, e: MailEvent, now = new Date(), read: MailReader = liveReader()) {
  const key = { provider: "resend", dedupe_key: eventId };
  must(await db.from("webhook_events").upsert({ ...key, payload: { type: e.type, email_id: e.emailId } },
    { onConflict: "provider,dedupe_key", ignoreDuplicates: true }));
  const row = must(await db.from("webhook_events").select("processed_at").eq("provider", key.provider).eq("dedupe_key", eventId).single()) as { processed_at: string | null };
  if (row.processed_at) return false;
  await applyEvent(db, e, now, read);
  must(await db.from("webhook_events").update({ processed_at: now.toISOString() }).eq("provider", key.provider).eq("dedupe_key", eventId));
  return true;
}
