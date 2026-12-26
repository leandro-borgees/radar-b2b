import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/lib/roles";
import { today } from "@/lib/format";
import { chunks, fetchAll } from "./fetch";
import { cohorts, localDay, periodResult, rate, responseTimes, saleFrom, spendBy, within,
  type Opp, type Period, type Sale, type Spend } from "./metrics";

/** Espelha o RLS: sem permissão o banco devolve vazio, que não pode virar "R$ 0". */
export const access = (role: Role) => ({
  pipeline: ["owner", "commercial_manager", "sales", "finance"].includes(role),
  finance: ["owner", "commercial_manager", "finance"].includes(role),
  media: ["owner", "commercial_manager", "media", "finance"].includes(role),
  response: ["owner", "commercial_manager", "sales"].includes(role),
});

const isDay = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
export function parsePeriod(q: { de?: string; ate?: string }, tz: string): Period {
  const to = isDay(q.ate) ? q.ate! : today(tz);
  const from = isDay(q.de) ? q.de! : `${to.slice(0, 7)}-01`;
  return from <= to ? { from, to } : { from: to, to: from };
}

/** `skip`: partes que a tela não mostra e não precisam vir do banco (o valor correspondente volta vazio). */
export async function loadReport(db: SupabaseClient, workspaceId: string, role: Role, p: Period, tz: string,
  skip: readonly ("spend" | "received" | "response")[] = []) {
  const can = access(role);
  // Folga nas bordas; o corte exato é feito no fuso da operação.
  const gte = new Date(Date.parse(p.from) - 86400000).toISOString();
  const lt = new Date(Date.parse(p.to) + 2 * 86400000).toISOString();
  const table = (name: string, cols: string) => db.from(name).select(cols).eq("workspace_id", workspaceId);

  const spend = can.media && !skip.includes("spend") ? await fetchAll<Spend>((a, b) => table("ad_metrics",
    "channel,campaign_external_id,creative_key,day,currency,cost_cents,impressions,clicks,source")
    .gte("day", p.from).lte("day", p.to).order("day").order("id").range(a, b)) : [];
  // Financeiro não lê campaigns: nesse caso aparece o ID externo.
  const campaigns = spend.length && role !== "finance"
    ? await fetchAll<{ external_id: string | null; name: string }>((a, b) => table("campaigns", "external_id,name").order("id").range(a, b)) : [];
  const campaignName = new Map(campaigns.map((c) => [c.external_id, c.name]));

  const opps = can.pipeline ? await fetchAll<Opp>((a, b) => table("opportunities",
    "id,title,created_at,qualified_at,won_at,attributed_origin")
    .or(`created_at.gte.${gte},won_at.gte.${gte}`).order("id").range(a, b)) : [];
  const day = (iso: string) => localDay(iso, tz);
  const entered = opps.filter((o) => within(day(o.created_at), p));

  const sales = new Map<string, Sale>();
  let receivedCents = 0, proposals = { count: 0, cents: 0 };
  if (can.finance) {
    type Q = { id: string; opportunity_id: string };
    type V = { id: string; quote_id: string; total_cents: number; version: number };
    type E = { quote_id: string; kind: string; amount_cents: number };
    type C = NonNullable<Parameters<typeof saleFrom>[2]> & { quote_version_id: string };
    const quotes: Q[] = [], versions: V[] = [], entries: E[] = [];
    for (const ids of chunks(opps.filter((o) => o.won_at).map((o) => o.id)))
      quotes.push(...await fetchAll<Q>((a, b) => table("quotes", "id,opportunity_id").in("opportunity_id", ids).order("id").range(a, b)));
    for (const ids of chunks(quotes.map((q) => q.id))) {
      versions.push(...await fetchAll<V>((a, b) => table("quote_versions", "id,quote_id,total_cents,version").in("quote_id", ids).eq("status", "approved").order("id").range(a, b)));
      entries.push(...await fetchAll<E>((a, b) => table("finance_entries", "quote_id,kind,amount_cents").in("quote_id", ids).order("id").range(a, b)));
    }
    const costs = new Map<string, C>();
    for (const ids of chunks(versions.map((v) => v.id))) {
      for (const c of await fetchAll<C>((a, b) => table("quote_version_costs",
        "quote_version_id,supply_cents,engraving_cents,other_direct_cents,packaging_cents,freight_cost_cents")
        .in("quote_version_id", ids).order("quote_version_id").range(a, b))) costs.set(c.quote_version_id, c);
    }
    // Um orçamento conta uma vez (versão aprovada mais recente); uma oportunidade pode ter vários.
    const latest = new Map<string, V>();
    for (const v of versions) if (v.version > (latest.get(v.quote_id)?.version ?? 0)) latest.set(v.quote_id, v);
    for (const q of quotes) {
      const v = latest.get(q.id);
      if (!v) continue;
      const s = saleFrom(q.opportunity_id, Number(v.total_cents), costs.get(v.id) ?? null, entries.filter((e) => e.quote_id === q.id));
      const prev = sales.get(q.opportunity_id);
      sales.set(q.opportunity_id, prev ? { ...s, netCents: s.netCents + prev.netCents,
        costCents: s.costCents === null || prev.costCents === null ? null : s.costCents + prev.costCents } : s);
    }
    const received = skip.includes("received") ? [] : await fetchAll<{ amount_cents: number }>((a, b) => table("finance_entries", "amount_cents")
      .eq("kind", "received").gte("occurred_on", p.from).lte("occurred_on", p.to).order("id").range(a, b));
    receivedCents = received.reduce((t, e) => t + Number(e.amount_cents), 0);
  }
  if (can.pipeline) {
    const open = await fetchAll<{ total_cents: number }>((a, b) => table("quote_versions", "total_cents")
      .eq("status", "published").gte("valid_until", today(tz)).order("id").range(a, b));
    proposals = { count: open.length, cents: open.reduce((t, v) => t + Number(v.total_cents), 0) };
  }

  let response: ReturnType<typeof responseTimes> | null = null;
  if (can.response && !skip.includes("response")) {
    const messages = await fetchAll<{ conversation_id: string; direction: string; created_at: string }>((a, b) =>
      table("messages", "conversation_id,direction,created_at").gte("created_at", gte).lt("created_at", lt).order("created_at").order("id").range(a, b));
    response = responseTimes(messages.filter((m) => within(day(m.created_at), p)));
  }

  const origins = new Map<string, number>();
  for (const o of entered) {
    const key = o.attributed_origin?.channel || "unknown";
    origins.set(key, (origins.get(key) ?? 0) + 1);
  }

  return {
    can,
    spendByChannel: spendBy(spend, (r) => r.channel),
    spendByCreative: spendBy(spend, (r) => `${campaignName.get(r.campaign_external_id) ?? r.campaign_external_id} / ${r.creative_key || "sem criativo"}`),
    demo: spend.some((s) => s.source === "demo"),
    foreignCurrency: spend.filter((s) => s.currency !== "BRL").length,
    origins: [...origins.entries()].sort((a, b) => b[1] - a[1]),
    entered: entered.length,
    qualificationRate: rate(entered.filter((o) => o.qualified_at).length, entered.length),
    result: periodResult(opps, sales, p, tz),
    cohorts: can.pipeline ? cohorts(opps, sales, spend, p, tz) : [],
    won: opps.filter((o) => o.won_at && within(day(o.won_at), p)).map((o) => ({ opp: o, sale: sales.get(o.id) })),
    spend, receivedCents, proposals, response,
  };
}
