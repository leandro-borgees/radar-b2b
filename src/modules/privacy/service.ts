/**
 * Direitos do titular (contato): exportar, corrigir e anonimizar, sempre a pedido do proprietário.
 * A supressão (e-mail/telefone) é mantida para a pessoa não voltar a ser abordada.
 * Nada aqui roda sozinho: a retenção só lista candidatos para revisão.
 * Exige cliente service_role; workspaceId resolvido no servidor.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { phoneE164 } from "@/lib/format";
import { hasSuppression, suppress, suppressionValues } from "@/modules/contacts/suppression";
import { chunks, fetchAll } from "@/modules/reports/fetch";

export const ANONYMOUS = "Titular anonimizado";
export const REMOVED = "[removido]";
/** O que a anonimização não alcança: precisa de revisão manual quando o pedido exigir. */
export const NOT_COVERED = [
  "Arquivos anexados e artes (podem conter o nome no conteúdo do arquivo)",
  "Registros brutos de webhooks, resultados de agentes, conversas com o assistente e rascunhos de reativação",
  "Nome digitado por quem decidiu uma proposta ou arte, e textos livres de auditoria",
  "Cópias em backups e nos provedores externos (WhatsApp, e-mail, anúncios)",
];

type Row = Record<string, unknown>;
type Contact = Row & { id: string; company_id: string | null; name: string; email: string | null; phone: string | null; whatsapp_permission: string };
type Res = { data: unknown; error: { message: string } | null };
function ok<T = Row[]>(r: Res): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

async function contactOf(db: SupabaseClient, ws: string, id: string) {
  const c = ok<Contact | null>(await db.from("contacts").select("*").eq("workspace_id", ws).eq("id", id).maybeSingle());
  if (!c) throw new Error("Contato não encontrado.");
  return c;
}

/** Tudo que se liga ao titular. Telefone compartilhado com outro contato não arrasta dados dele. */
async function linked(db: SupabaseClient, ws: string, c: Contact) {
  const by = (table: string, column: string, values: string[]) => values.length
    ? Promise.all(chunks(values).map((part) => fetchAll<Row>((a, b) => db.from(table).select("*").eq("workspace_id", ws)
      .in(column, part).order("id").range(a, b)))).then((r) => r.flat())
    : Promise.resolve([] as Row[]);
  const phones = c.phone ? [...new Set([c.phone, ...suppressionValues("phone", c.phone)])] : [];
  const shared = phones.length ? (await by("contacts", "phone", phones)).some((x) => x.id !== c.id) : false;
  const merge = (...lists: Row[][]) => [...new Map(lists.flat().map((r) => [r.id, r])).values()];

  const opportunities = await by("opportunities", "contact_id", [c.id]);
  const oppIds = opportunities.map((o) => o.id as string);
  const conversations = merge(await by("conversations", "contact_id", [c.id]),
    (await by("conversations", "phone", shared ? [] : phones)).filter((x) => !x.contact_id));
  const quoteRequests = merge(await by("quote_requests", "opportunity_id", oppIds),
    await by("quote_requests", "phone", shared ? [] : phones));
  return {
    opportunities, conversations, quoteRequests,
    evidence: await by("contact_evidence", "contact_id", [c.id]),
    messages: await by("messages", "conversation_id", conversations.map((x) => x.id as string)),
    outreach: await by("outreach_messages", "contact_id", [c.id]),
    enrollments: await by("cadence_enrollments", "contact_id", [c.id]),
    sequences: await by("sequences", "contact_id", [c.id]),
    pastOrders: await by("past_orders", "contact_id", [c.id]),
    activities: await by("activities", "opportunity_id", oppIds),
    qualifications: await by("lead_qualifications", "opportunity_id", oppIds),
    conversions: await by("conversion_events", "opportunity_id", oppIds),
  };
}

export async function exportSubject(db: SupabaseClient, ws: string, contactId: string) {
  const contact = await contactOf(db, ws, contactId);
  const data = await linked(db, ws, contact);
  const values = [contact.email && suppressionValues("email", contact.email), contact.phone && suppressionValues("phone", contact.phone)]
    .flatMap((v) => v || []);
  const suppressions = values.length
    ? ok(await db.from("suppressions").select("channel,value,reason,created_at").eq("workspace_id", ws).in("value", values)) : [];
  const company = contact.company_id
    ? ok<Row | null>(await db.from("companies").select("name,city,state").eq("workspace_id", ws).eq("id", contact.company_id).maybeSingle()) : null;
  return { generatedAt: new Date().toISOString(), contact, company, ...data, suppressions, notCovered: NOT_COVERED };
}

export type Correction = { name: string; job_title: string | null; email: string | null; phone: string | null };

/** Corrige o cadastro. Se o valor antigo estava suprimido, o novo também fica: corrigir não contorna opt-out. */
export async function correctSubject(db: SupabaseClient, ws: string, contactId: string, next: Correction) {
  const c = await contactOf(db, ws, contactId);
  const phone = next.phone ? phoneE164(next.phone) : null;
  if (next.phone && !phone) throw new Error("Telefone inválido.");
  const email = next.email?.trim().toLowerCase() || null;
  for (const channel of ["email", "whatsapp", "phone"] as const) {
    const before = channel === "email" ? c.email : c.phone, after = channel === "email" ? email : phone;
    if (!before || !after || suppressionValues(channel, before)[0] === suppressionValues(channel, after)[0]) continue;
    if (await hasSuppression(db, ws, channel, before)) await suppress(db, ws, channel, after, "Mantida na correção de dados do titular");
  }
  ok(await db.from("contacts").update({ name: next.name, job_title: next.job_title, email, phone })
    .eq("workspace_id", ws).eq("id", contactId));
  return (["name", "job_title", "email", "phone"] as const).filter((k) => (c[k] ?? null) !== ({ ...next, email, phone })[k]);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Anonimiza mantendo linhas, datas, etapas e valores (os indicadores não mudam). O contato é o último
 * passo: se algo falhar no meio, ele ainda tem e-mail/telefone para repetir a operação.
 */
export async function anonymizeSubject(db: SupabaseClient, ws: string, contactId: string) {
  const c = await contactOf(db, ws, contactId);
  const d = await linked(db, ws, c);
  const reason = "Titular anonimizado a pedido (LGPD)";
  if (c.email && suppressionValues("email", c.email).length) await suppress(db, ws, "any", c.email, reason);
  if (c.phone) for (const value of suppressionValues("any", c.phone)) await suppress(db, ws, "any", value, reason);

  const patch = async (table: string, ids: unknown[], values: Row) => {
    for (const part of chunks(ids as string[])) ok(await db.from(table).update(values).eq("workspace_id", ws).in("id", part));
  };
  const ids = (rows: Row[]) => rows.map((r) => r.id);

  await patch("messages", ids(d.messages), { body: null, media: null });
  await patch("messages", ids(d.messages.filter((m) => m.status === "queued")), { status: "blocked", status_detail: reason });
  for (const conv of d.conversations) {
    // phone é obrigatório e único por operação.
    await patch("conversations", [conv.id], { phone: `anon-${String(conv.id)}`, referral: null, status: "closed" });
  }
  await patch("outreach_messages", ids(d.outreach), { body: REMOVED, subject: null, context: {}, result: null, block_reason: null });
  const stop = { status: "stopped", stop_reason: reason, next_at: null };
  await patch("cadence_enrollments", ids(d.enrollments.filter((e) => e.status !== "done")), stop);
  await patch("sequences", ids(d.sequences.filter((e) => e.status !== "done")), stop);
  for (const q of d.quoteRequests) {
    await patch("quote_requests", [q.id], {
      name: ANONYMOUS, phone: "anonimizado", description: null, origin: { channel: (q.origin as { channel?: string } | null)?.channel ?? "unknown" },
      // CPF é dado pessoal; CNPJ é da empresa.
      ...(String(q.document ?? "").replace(/\D/g, "").length === 14 ? {} : { document: null }),
    });
  }
  const name = c.name.trim();
  const scrub = (v: unknown) => (typeof v === "string" && name.length > 2 ? v.replace(new RegExp(escape(name), "gi"), ANONYMOUS) : v);
  for (const o of d.opportunities) {
    await patch("opportunities", [o.id], {
      title: scrub(o.title), signal_reason: scrub(o.signal_reason), next_action: scrub(o.next_action), viability_note: scrub(o.viability_note),
    });
  }
  // O texto das atividades de etapa é o nome da etapa e conta nos indicadores.
  await patch("activities", ids(d.activities.filter((a) => a.kind !== "stage")), { body: null });
  await patch("lead_qualifications", ids(d.qualifications), { data: {}, summary: null, suggested_reply: null, handoff_reason: null });
  await patch("conversion_events", ids(d.conversions), { payload: {} });
  await patch("conversion_events", ids(d.conversions.filter((e) => e.status === "pending")), { status: "skipped", detail: reason });
  if (d.evidence.length) ok(await db.from("contact_evidence").delete().eq("workspace_id", ws).eq("contact_id", contactId));
  ok(await db.from("contacts").update({
    name: ANONYMOUS, job_title: null, email: null, phone: null, source: "anonimizado", permission_source: null, permission_at: null,
    whatsapp_permission: "opted_out",
  }).eq("workspace_id", ws).eq("id", contactId));
  return { conversations: d.conversations.length, messages: d.messages.length, opportunities: d.opportunities.length, quoteRequests: d.quoteRequests.length };
}

/** radar_settings.channels.privacy.retention_months; ausente ou inválido = desligado. */
export function retentionMonths(channels: unknown): number | null {
  const n = (channels as { privacy?: { retention_months?: unknown } } | null)?.privacy?.retention_months;
  return typeof n === "number" && Number.isInteger(n) && n >= 6 && n <= 120 ? n : null;
}

export const RETENTION_PAGE = 100;
/**
 * Contatos antigos sem conversa, contato ou oportunidade desde o corte. Só lista: a pessoa decide
 * um a um. A página vem do banco; os com movimento recente saem dela.
 */
export async function retentionCandidates(db: SupabaseClient, ws: string, months: number, page = 1, now = new Date()) {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  const since = cutoff.toISOString();
  const from = (page - 1) * RETENTION_PAGE;
  const rows = ok<{ id: string; name: string; created_at: string }[]>(await db.from("contacts").select("id,name,created_at")
    .eq("workspace_id", ws).neq("name", ANONYMOUS).lt("created_at", since)
    .order("created_at").order("id").range(from, from + RETENTION_PAGE));
  const list = rows.slice(0, RETENTION_PAGE), ids = list.map((r) => r.id);
  const active = new Set<unknown>();
  if (ids.length) {
    const recent = async (table: string, column: string) => {
      const found = ok(await db.from(table).select("contact_id").eq("workspace_id", ws).in("contact_id", ids).gte(column, since));
      for (const r of found) active.add(r.contact_id);
    };
    await recent("conversations", "last_inbound_at");
    await recent("opportunities", "created_at");
    await recent("outreach_messages", "created_at");
    await recent("past_orders", "ordered_on");
  }
  return { candidates: list.filter((r) => !active.has(r.id)), hasNext: rows.length > RETENTION_PAGE };
}
