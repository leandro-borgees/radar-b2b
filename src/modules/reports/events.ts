/**
 * Eventos canônicos do funil, derivados do que o CRM já registrou. Nada é regravado nem inventado: etapa
 * sem data registrada fica sem data (`at: null`). Id = tipo + registro de origem, então repetir não duplica.
 */
import { stageByKey } from "@/modules/crm/stages";
import type { SupabaseClient } from "@supabase/supabase-js";
import { messageFact, outreachFact } from "@/modules/marketing/contact-channels";
import { chunks, fetchAll } from "./fetch";
import { isOrder, localDay, median, type Opp, type Sale } from "./metrics";
import { loadExclusions, loadSales } from "./sales";

export const EVENT_STAGES = {
  lead: "Lead", contact: "Contato", outbound: "Primeiro contato nosso", reply: "Resposta do cliente", qualified: "Qualificado", quote: "Cotação",
  proposal: "Proposta", negotiation: "Negociação", order: "Pedido fechado", lost: "Perda", reopened: "Reabertura", invoiced: "Faturamento", received: "Recebimento",
} as const;
export type EventStage = keyof typeof EVENT_STAGES;

/** Versão do contrato dos eventos: 2 = etapa reconhecida pelo id/chave, não pelo nome. */
export const FUNNEL_EVENT_VERSION = 2;

export type FunnelEvent = {
  version: typeof FUNNEL_EVENT_VERSION;
  id: string; workspaceId: string; opportunityId: string; stage: EventStage; at: string | null;
  source: string; channel: string | null; campaign: string | null; valueCents: number | null;
  /** "BRL" quando há valor ou custo. `costCents` é o custo da venda; nulo = desconhecido, não zero. */
  currency: "BRL" | null; costCents: number | null;
  /** Registro de origem (tabela:id) que comprova o evento. */
  evidence: string;
  /** Teste, simulação ou duplicado: fica no histórico e fora das contas. */
  excluded: "test" | "simulation" | "duplicate" | null;
  reason: string | null;
  /** Aconteceu, mas não vale mais (reaberto ou cancelado): fica no histórico e fora das contas. */
  superseded: boolean;
};

type Row = Record<string, unknown>;
export type EventRows = {
  opportunities: Row[]; stages: { name: string; kind: string; id: string; key?: string | null }[]; activities: Row[]; outreach: Row[];
  conversations: Row[]; messages: Row[]; quotes: Row[]; versions: Row[]; finance: Row[];
  exclusions: Map<string, "test" | "simulation" | "duplicate">; sales: Map<string, Sale>;
};

const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

export function buildEvents(workspaceId: string, r: EventRows): FunnelEvent[] {
  const out = new Map<string, FunnelEvent>();
  const opps = new Map(r.opportunities.map((o) => [String(o.id), o]));
  const byId = new Map(r.stages.map((s) => [s.id, s])), byName = new Map(r.stages.map((s) => [s.name, s]));
  const negotiation = stageByKey(r.stages, "negotiation")?.id;
  const add = (opportunityId: string, stage: EventStage, key: string, at: string | null, source: string, extra: Partial<FunnelEvent> = {}) => {
    const o = opps.get(opportunityId);
    if (!o) return;
    const origin = (o.attributed_origin ?? {}) as { channel?: string; utm_campaign?: string; campaign_id?: string };
    out.set(`${stage}:${key}`, {
      version: FUNNEL_EVENT_VERSION, id: `${stage}:${key}`, workspaceId, opportunityId, stage, at, source,
      channel: origin.channel && origin.channel !== "unknown" ? origin.channel : null,
      campaign: origin.utm_campaign || origin.campaign_id || null,
      valueCents: null, currency: extra.valueCents == null ? null : "BRL", costCents: null, evidence: `${source}:${opportunityId}`,
      reason: null, superseded: false, excluded: r.exclusions.get(opportunityId) ?? null, ...extra,
    });
  };
  /** Primeira data registrada por oportunidade. */
  const first = () => new Map<string, { at: string; source: string; evidence: string }>();
  const keep = (map: ReturnType<typeof first>, id: string, at: string | null, source: string, record: unknown = id) => {
    if (at && (map.get(id)?.at ?? "9") > at) map.set(id, { at, source, evidence: `${source.split(".")[0]}:${record}` });
  };
  const contacts = first(), outbound = first(), replies = first(), quoted = first(), proposals = first(), negotiations = first();

  for (const m of r.outreach) {
    const f = outreachFact(m as never);
    if (!f.opportunityId || !["sent", "delivered", "manual"].includes(f.state)) continue;
    keep(contacts, f.opportunityId, iso(f.at), "outreach_messages", m.id);
    keep(outbound, f.opportunityId, iso(f.at), "outreach_messages", m.id);
    const repliedAt = (m.context as { replied_at?: string } | null)?.replied_at;
    keep(replies, f.opportunityId, iso(repliedAt), "outreach_messages", m.id);
  }
  const conversations = new Map(r.conversations.map((c) => [c.id, c]));
  for (const m of r.messages) {
    const c = conversations.get(m.conversation_id);
    const f = c && messageFact(m as never, String(c.phone), (c.opportunity_id as string) || null);
    if (!f?.opportunityId || !["sent", "delivered", "manual", "inbound"].includes(f.state)) continue;
    keep(contacts, f.opportunityId, iso(f.at), "messages", m.id);
    keep(f.state === "inbound" ? replies : outbound, f.opportunityId, iso(f.at), "messages", m.id);
  }
  for (const [id, o] of opps) {
    keep(contacts, id, iso(o.inbound_at), "opportunities.inbound_at");
    keep(replies, id, iso(o.inbound_at), "opportunities.inbound_at");
  }
  const quoteOpp = new Map(r.quotes.map((q) => [q.id, String(q.opportunity_id)]));
  for (const q of r.quotes) keep(quoted, String(q.opportunity_id), iso(q.created_at), "quotes", q.id);
  for (const v of r.versions) {
    const id = quoteOpp.get(v.quote_id);
    if (id) keep(proposals, id, iso(v.published_at), "quote_versions", v.id);
  }

  // Histórico de etapas, em ordem: negociação, perdas e reaberturas.
  const closed = new Set<string>(), lost = new Map<string, string>(), lostBy = new Map<string, unknown>();
  for (const a of [...r.activities].sort((x, y) => String(iso(x.occurred_at)).localeCompare(String(iso(y.occurred_at))))) {
    const id = String(a.opportunity_id), stage = byId.get(String(a.stage_id)) ?? byName.get(String(a.body ?? "")), kind = stage?.kind;
    if (stage && stage.id === negotiation) keep(negotiations, id, iso(a.occurred_at), "activities", a.id);
    // A última perda registrada é a que vale.
    if (kind === "lost") { lost.set(id, iso(a.occurred_at)!); lostBy.set(id, a.id); }
    if (kind === "won" || kind === "lost") closed.add(id);
    else if (kind === "open" && closed.delete(id)) add(id, "reopened", String(a.id), iso(a.occurred_at), "activities", { evidence: `activities:${a.id}` });
  }

  for (const [id, o] of opps) {
    add(id, "lead", id, iso(o.created_at), "opportunities");
    if (o.qualified_at) add(id, "qualified", id, iso(o.qualified_at), "opportunities");
    const opp = { ...o, stage_kind: byId.get(String(o.stage_id))?.kind } as unknown as Opp;
    if (o.won_at) add(id, "order", id, iso(o.won_at), "opportunities",
      { valueCents: r.sales.get(id)?.netCents ?? null, costCents: r.sales.get(id)?.costCents ?? null,
        currency: r.sales.has(id) ? "BRL" : null, superseded: !isOrder(opp, r.sales) });
    // Sem registro da mudança de etapa, a perda não tem data. Perda reaberta continua no histórico.
    if (o.loss_reason || lost.has(id)) add(id, "lost", id, lost.get(id) ?? null, lost.has(id) ? "activities" : "opportunities",
      { reason: o.loss_reason ? String(o.loss_reason) : null, superseded: !o.loss_reason,
        ...(lostBy.has(id) ? { evidence: `activities:${lostBy.get(id)}` } : {}) });
  }
  for (const [stage, map] of [["contact", contacts], ["outbound", outbound], ["reply", replies], ["quote", quoted], ["proposal", proposals], ["negotiation", negotiations]] as const) {
    for (const [id, x] of map) add(id, stage, id, x.at, x.source, { evidence: x.evidence });
  }
  for (const e of r.finance) {
    const id = quoteOpp.get(e.quote_id);
    // Faturamento e recebimento são registrados só com o dia.
    const day = e.occurred_on instanceof Date ? e.occurred_on.toISOString().slice(0, 10) : String(e.occurred_on).slice(0, 10);
    if (id && (e.kind === "received" || e.kind === "invoiced")) {
      add(id, e.kind, String(e.id), day, "finance_entries", { valueCents: Number(e.amount_cents), evidence: `finance_entries:${e.id}` });
    }
  }
  return [...out.values()].sort((a, b) => String(a.at).localeCompare(String(b.at)) || a.id.localeCompare(b.id));
}

/** Eventos das oportunidades que entraram no período (dias no fuso da operação). */
export async function loadFunnelEvents(db: SupabaseClient, ws: string, o: { from: string; to: string; timezone: string }) {
  const all = (table: string, cols: string) => fetchAll<Row>((a, b) => db.from(table).select(cols).eq("workspace_id", ws).order("id").range(a, b));
  const opportunities = (await all("opportunities", "id,created_at,inbound_at,qualified_at,won_at,loss_reason,attributed_origin,stage_id"))
    .filter((x) => { const d = localDay(String(x.created_at), o.timezone); return d >= o.from && d <= o.to; });
  if (!opportunities.length) return [];
  const [stages, activities, outreach, conversations, messages, quotes, versions, finance, { ids: exclusions }] = await Promise.all([
    all("funnel_stages", "*"), all("activities", "*"),
    all("outreach_messages", "id,channel,status,context,opportunity_id,created_at,occurred_at"),
    all("conversations", "id,phone,opportunity_id"), all("messages", "id,conversation_id,direction,status,created_at"),
    all("quotes", "id,opportunity_id,created_at"), all("quote_versions", "id,quote_id,published_at"),
    all("finance_entries", "id,quote_id,kind,amount_cents,occurred_on"), loadExclusions(db, ws),
  ]);
  const sales: Map<string, Sale> = new Map();
  for (const ids of chunks(opportunities.filter((x) => x.won_at).map((x) => String(x.id)))) {
    for (const [id, sale] of await loadSales(db, ws, ids)) sales.set(id, sale);
  }
  return buildEvents(ws, {
    opportunities, stages: stages as EventRows["stages"], activities: activities.filter((a) => a.kind === "stage"),
    outreach, conversations, messages, quotes, versions, finance, exclusions, sales,
  });
}

/** Por oportunidade válida, a data de cada etapa (a primeira). */
export function journeys(events: FunnelEvent[]) {
  const map = new Map<string, Partial<Record<EventStage, string | null>>>();
  for (const e of events) {
    if (e.excluded || e.superseded) continue;
    const j = map.get(e.opportunityId) ?? map.set(e.opportunityId, {}).get(e.opportunityId)!;
    if (!(e.stage in j)) j[e.stage] = e.at;
  }
  return [...map.values()].filter((j) => "lead" in j);
}

export type Journey = Partial<Record<EventStage, string | null>>;
type Transition = { stage: string; eligible(j: Journey): boolean; passed(j: Journey): boolean; needs?: EventStage };
const has = (j: Journey, ...stages: EventStage[]) => stages.some((s) => s in j);
/** Passagens além das três do painel. `needs`: só entra quando a etapa é de fato usada. */
export const TRANSITIONS: Transition[] = [
  { stage: "Lead → contato", eligible: (j) => has(j, "lead"), passed: (j) => has(j, "contact", "reply") },
  // Só quando fomos nós que começamos: quem chegou chamando não "respondeu".
  { stage: "Contato → resposta", eligible: (j) => !!j.outbound && (!j.reply || j.reply > j.outbound), passed: (j) => !!j.reply },
  { stage: "Qualificado → cotação", eligible: (j) => has(j, "qualified"), passed: (j) => has(j, "quote", "proposal") },
  { stage: "Cotação → proposta", eligible: (j) => has(j, "quote"), passed: (j) => has(j, "proposal") },
  // Pedido fechado direto, sem negociação registrada, não é elegível.
  { stage: "Proposta → negociação", needs: "negotiation", eligible: (j) => has(j, "proposal") && (has(j, "negotiation") || !has(j, "order")),
    passed: (j) => has(j, "negotiation") },
  { stage: "Pedido → faturamento", needs: "invoiced", eligible: (j) => has(j, "order"), passed: (j) => has(j, "invoiced") },
  { stage: "Faturamento → recebimento", needs: "received", eligible: (j) => has(j, "invoiced"), passed: (j) => has(j, "received") },
];

/** Dias corridos da entrada até a primeira proposta e até o pedido. */
export function stageTimes(events: FunnelEvent[], minSample: number) {
  const list = journeys(events);
  const measure = (label: string, stage: "proposal" | "order") => {
    const spans = list.flatMap((j) => (j[stage] && j.lead ? [(Date.parse(j[stage]!) - Date.parse(j.lead)) / 86_400_000] : []));
    const valid = spans.filter((d) => d >= 0), m = median(valid);
    return { label, medianDays: m === null ? null : Math.round(m * 10) / 10, n: valid.length,
      /** Registro posterior à própria etapa (importação, por exemplo): fora da mediana. */
      inconsistent: spans.length - valid.length, insufficient: valid.length < minSample };
  };
  return [measure("Entrada até a primeira proposta", "proposal"), measure("Entrada até o pedido fechado", "order")];
}
