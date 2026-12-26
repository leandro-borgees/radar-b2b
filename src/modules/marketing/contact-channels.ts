/**
 * Visão única por canal de contato, do preparado ao ganho. Simulação é contada à parte e nunca
 * entra em envio, resposta, cotação ou ganho. Cotados e ganhos são oportunidades que receberam
 * contato real no canal: a mesma venda pode aparecer em mais de um canal (não some as linhas).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { localDay, within, type Period } from "@/modules/reports/metrics";

export const CONTACT_CHANNELS = [
  { key: "email", label: "E-mail", cost: "email" },
  { key: "whatsapp", label: "WhatsApp", cost: "whatsapp" },
  { key: "webchat", label: "Chat do site", cost: "site" },
  { key: "call", label: "Ligação", cost: "phone" },
  { key: "linkedin", label: "LinkedIn", cost: "linkedin" },
  { key: "visit", label: "Visita", cost: "regional_visits" },
  { key: "other", label: "Outro", cost: null },
] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number]["key"];

/** Uma linha por mensagem preparada ou recebida, já traduzida do banco. */
export type Fact = {
  channel: ContactChannel; at: string; opportunityId: string | null;
  state: "prepared" | "scheduled" | "simulated" | "sent" | "delivered" | "manual" | "refused" | "failed" | "uncertain" | "discarded" | "inbound";
  replied?: boolean;
};
export type ChannelRow = {
  channel: ContactChannel; label: string; prepared: number; scheduled: number; simulated: number; sent: number; delivered: number;
  manual: number; refused: number; failed: number; uncertain: number; inbound: number;
  contacted: number; replied: number; quoted: number; won: number; monthlyCostCents: number | null;
};

type OutreachRow = { channel: string; status: string; context: Record<string, unknown> | null; opportunity_id: string | null; created_at: string; occurred_at: string | null };
export function outreachFact(m: OutreachRow): Fact {
  const c = m.context ?? {};
  const state: Fact["state"] = m.status === "draft" ? (c.scheduled_at ? "scheduled" : c.simulated_at ? "simulated" : "prepared")
    : m.status === "simulated" ? "simulated"
    : m.status === "sent" ? (c.delivered_at ? "delivered" : "sent")
    : m.status === "replied" || m.status === "bounced" ? (m.status === "bounced" ? "failed" : c.delivered_at ? "delivered" : "sent")
    : m.status === "done_manual" ? "manual"
    : m.status === "blocked" ? "refused"
    : m.status === "failed" ? (c.delivery === "uncertain" ? "uncertain" : "failed") : "discarded";
  return {
    channel: CONTACT_CHANNELS.some((x) => x.key === m.channel) ? m.channel as ContactChannel : "other",
    at: m.occurred_at ?? m.created_at, opportunityId: m.opportunity_id, state, replied: m.status === "replied" || !!c.replied_at,
  };
}

/** Mensagens do núcleo de conversas. E-mail enviado vem do histórico de abordagens; daqui, só o recebido. */
export function messageFact(m: { direction: string; status: string; created_at: string }, phone: string, opportunityId: string | null): Fact | null {
  const channel: ContactChannel = phone.startsWith("web:") ? "webchat" : phone.startsWith("mail:") ? "email" : "whatsapp";
  const base = { channel, at: m.created_at, opportunityId };
  if (m.direction === "in") return { ...base, state: "inbound" };
  if (channel === "email" || m.direction === "note") return null;
  if (m.direction === "manual_log") return { ...base, state: channel === "webchat" ? "sent" : "manual" };
  if (channel === "webchat") return null; // resposta automática exibida na própria página
  const state = ({ recorded: "simulated", queued: "scheduled", accepted: "sent", sent: "sent", delivered: "delivered", read: "delivered",
    failed: "failed", blocked: "refused" } as const)[m.status as "sent"];
  return state ? { ...base, state } : null;
}

const REAL = new Set<Fact["state"]>(["sent", "delivered", "manual"]);

export function summarize(facts: Fact[], opts: {
  quoted: Map<string, string>; won: Map<string, string>; costs: Map<string, number>;
}): ChannelRow[] {
  return CONTACT_CHANNELS.map(({ key, label, cost }) => {
    const own = facts.filter((f) => f.channel === key);
    const count = (...states: Fact["state"][]) => own.filter((f) => states.includes(f.state)).length;
    // Primeiro contato real por oportunidade; no chat do site quem começa é o visitante.
    const first = new Map<string, number>();
    for (const f of own) {
      if (!f.opportunityId || !(REAL.has(f.state) || (key === "webchat" && f.state === "inbound"))) continue;
      const t = Date.parse(f.at);
      if (!(first.get(f.opportunityId)! <= t)) first.set(f.opportunityId, t);
    }
    const after = (dates: Map<string, string>) => [...first].filter(([id, t]) => Date.parse(dates.get(id) ?? "") >= t).length;
    const replied = new Set(own.filter((f) => f.opportunityId && first.has(f.opportunityId)
      && (f.replied || (key !== "webchat" && f.state === "inbound" && Date.parse(f.at) >= first.get(f.opportunityId)!))).map((f) => f.opportunityId));
    return {
      channel: key, label, prepared: own.length - count("inbound"), scheduled: count("scheduled"), simulated: count("simulated"),
      // Entregue é parte do enviado; devolvido conta em falhas.
      sent: count("sent", "delivered"), delivered: count("delivered"), manual: count("manual"), refused: count("refused"),
      failed: count("failed"), uncertain: count("uncertain"), inbound: count("inbound"),
      contacted: first.size, replied: replied.size, quoted: after(opts.quoted), won: after(opts.won),
      monthlyCostCents: cost && opts.costs.get(cost) ? opts.costs.get(cost)! : null,
    };
  });
}

export async function loadContactChannels(db: SupabaseClient, ws: string, p: Period, tz: string) {
  const table = (name: string, cols: string) => db.from(name).select(cols).eq("workspace_id", ws);
  const gte = new Date(Date.parse(p.from) - 86_400_000).toISOString();
  const inPeriod = (at: string) => within(localDay(at, tz), p);
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : "");

  const outreach = await fetchAll<OutreachRow>((a, b) => table("outreach_messages", "channel,status,context,opportunity_id,created_at,occurred_at")
    .gte("created_at", gte).order("id").range(a, b));
  type Msg = { conversation_id: string; direction: string; status: string; created_at: string };
  const messages = await fetchAll<Msg>((a, b) => table("messages", "conversation_id,direction,status,created_at").gte("created_at", gte).order("id").range(a, b));
  const conversations = await fetchAll<{ id: string; phone: string; opportunity_id: string | null }>((a, b) =>
    table("conversations", "id,phone,opportunity_id").order("id").range(a, b));
  const byId = new Map(conversations.map((c) => [c.id, c]));

  const facts = [
    ...outreach.map(outreachFact),
    ...messages.flatMap((m) => {
      const c = byId.get(m.conversation_id);
      const f = c && messageFact(m, c.phone, c.opportunity_id);
      return f ? [f] : [];
    }),
  ].map((f) => ({ ...f, at: iso(f.at) })).filter((f) => inPeriod(f.at));

  const ids = [...new Set(facts.flatMap((f) => (f.opportunityId ? [f.opportunityId] : [])))];
  const won = new Map<string, string>(), quoted = new Map<string, string>();
  const quotes: { id: string; opportunity_id: string }[] = [];
  for (const part of chunks(ids)) {
    for (const o of await fetchAll<{ id: string; won_at: unknown }>((a, b) => table("opportunities", "id,won_at").in("id", part).order("id").range(a, b)))
      if (o.won_at) won.set(o.id, iso(o.won_at));
    quotes.push(...await fetchAll<{ id: string; opportunity_id: string }>((a, b) => table("quotes", "id,opportunity_id").in("opportunity_id", part).order("id").range(a, b)));
  }
  const opp = new Map(quotes.map((q) => [q.id, q.opportunity_id]));
  for (const part of chunks(quotes.map((q) => q.id))) {
    for (const v of await fetchAll<{ quote_id: string; published_at: unknown }>((a, b) => table("quote_versions", "quote_id,published_at").in("quote_id", part).order("id").range(a, b))) {
      const id = opp.get(v.quote_id)!, at = iso(v.published_at);
      // A publicação mais recente: basta uma depois do primeiro contato.
      if (at && at > (quoted.get(id) ?? "")) quoted.set(id, at);
    }
  }
  const configs = await fetchAll<{ channel: string; monthly_cost_cents: number }>((a, b) => table("channel_configs", "channel,monthly_cost_cents").order("channel").range(a, b));
  return summarize(facts, { quoted, won, costs: new Map(configs.map((c) => [c.channel, Number(c.monthly_cost_cents)])) });
}
