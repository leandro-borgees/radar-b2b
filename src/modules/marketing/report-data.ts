/** Leitura do relatório. Consultas separadas (sem relacionamento embutido). */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/lib/roles";
import { fillCampaigns } from "@/modules/ads/account";
import { access } from "@/modules/reports/data";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { localDay, saleFrom, within, type Period, type Sale } from "@/modules/reports/metrics";
import { buildReport, lastTouch, type AdSpend, type Lead, type Model, type Touch } from "./report";

export async function loadAttribution(db: SupabaseClient, workspaceId: string, role: Role, p: Period, tz: string,
  model: Model = "first") {
  const can = access(role);
  const table = (name: string, cols: string) => db.from(name).select(cols).eq("workspace_id", workspaceId);
  const gte = new Date(Date.parse(p.from) - 86_400_000).toISOString();
  const lt = new Date(Date.parse(p.to) + 2 * 86_400_000).toISOString();

  const spend = can.media ? await fetchAll<AdSpend>((a, b) => table("ad_metrics", "channel,campaign_external_id,currency,cost_cents,source")
    .gte("day", p.from).lte("day", p.to).order("id").range(a, b)) : null;
  const all = can.pipeline ? await fetchAll<Lead & { created_at: string }>((a, b) => table("opportunities",
    "id,company_id,contact_id,created_at,qualified_at,won_at,attributed_origin").gte("created_at", gte).lt("created_at", lt)
    .order("id").range(a, b)) : [];
  const cohort = all.filter((o) => within(localDay(o.created_at, tz), p));
  let chosen = cohort, untouched = 0;
  if (model === "last") {
    const touches: Touch[] = [];
    for (const ids of chunks(cohort.map((o) => o.id)))
      touches.push(...await fetchAll<Touch>((a, b) => table("touchpoints", "opportunity_id,channel,origin,occurred_at")
        .in("opportunity_id", ids).order("id").range(a, b)));
    ({ leads: chosen, untouched } = lastTouch(cohort, touches));
  }
  const leads = can.media ? await fillCampaigns(db, workspaceId, chosen) : chosen;

  let sales: Map<string, Sale> | null = null;
  if (can.finance) {
    sales = new Map();
    type Q = { id: string; opportunity_id: string };
    type V = { id: string; quote_id: string; total_cents: number; version: number };
    type E = { quote_id: string; kind: string; amount_cents: number };
    type C = NonNullable<Parameters<typeof saleFrom>[2]> & { quote_version_id: string };
    const quotes: Q[] = [], versions: V[] = [], entries: E[] = [];
    for (const ids of chunks(leads.filter((l) => l.won_at).map((l) => l.id)))
      quotes.push(...await fetchAll<Q>((a, b) => table("quotes", "id,opportunity_id").in("opportunity_id", ids).order("id").range(a, b)));
    for (const ids of chunks(quotes.map((q) => q.id))) {
      versions.push(...await fetchAll<V>((a, b) => table("quote_versions", "id,quote_id,total_cents,version")
        .in("quote_id", ids).eq("status", "approved").order("id").range(a, b)));
      entries.push(...await fetchAll<E>((a, b) => table("finance_entries", "quote_id,kind,amount_cents").in("quote_id", ids).order("id").range(a, b)));
    }
    const costs = new Map<string, C>();
    for (const ids of chunks(versions.map((v) => v.id))) {
      for (const c of await fetchAll<C>((a, b) => table("quote_version_costs",
        "quote_version_id,supply_cents,engraving_cents,other_direct_cents,packaging_cents,freight_cost_cents")
        .in("quote_version_id", ids).order("quote_version_id").range(a, b))) costs.set(c.quote_version_id, c);
    }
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
  }
  const monthlyCosts = await fetchAll<{ channel: string; monthly_cost_cents: number }>((a, b) =>
    table("channel_configs", "channel,monthly_cost_cents").order("id").range(a, b));
  const days = Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86_400_000) + 1;
  return { can, untouched, ...buildReport({ leads, sales, spend, monthlyCosts, days }) };
}
