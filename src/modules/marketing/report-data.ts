/** Leitura do relatório. Consultas separadas (sem relacionamento embutido). */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/lib/roles";
import { fillCampaigns } from "@/modules/ads/account";
import { access } from "@/modules/reports/data";
import { loadExclusions, loadSales } from "@/modules/reports/sales";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { localDay, stillWon, within, type Period, type Sale } from "@/modules/reports/metrics";
import { buildReport, lastTouch, type AdSpend, type Lead, type Model, type Touch } from "./report";

type Extra = { stage_id?: string; loss_reason?: string | null };

export async function loadAttribution(db: SupabaseClient, workspaceId: string, role: Role, p: Period, tz: string,
  model: Model = "first", windowDays: number | null = null) {
  const can = access(role);
  const table = (name: string, cols: string) => db.from(name).select(cols).eq("workspace_id", workspaceId);
  const gte = new Date(Date.parse(p.from) - 86_400_000).toISOString();
  const lt = new Date(Date.parse(p.to) + 2 * 86_400_000).toISOString();

  const spend = can.media ? await fetchAll<AdSpend>((a, b) => table("ad_metrics", "channel,campaign_external_id,currency,cost_cents,source")
    .gte("day", p.from).lte("day", p.to).order("id").range(a, b)) : null;
  const all = can.pipeline ? await fetchAll<Lead & { created_at: string }>((a, b) => table("opportunities",
    "id,company_id,contact_id,created_at,qualified_at,won_at,attributed_origin,loss_reason,stage_id").gte("created_at", gte).lt("created_at", lt)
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
  const filled = can.media ? await fillCampaigns(db, workspaceId, chosen) : chosen;

  // Pedido válido pela mesma regra do painel. Sem permissão de financeiro, o RLS não mostra cancelamentos.
  const stages = await fetchAll<{ id: string; kind: string }>((a, b) => table("funnel_stages", "id,kind").order("id").range(a, b));
  const kinds = new Map(stages.map((s) => [s.id, s.kind]));
  const { ids: excluded } = await loadExclusions(db, workspaceId);
  const counted = filled.filter((l) => !excluded.has(l.id))
    .map((l) => ({ ...l, stage_kind: kinds.get((l as Extra).stage_id ?? "") }));
  const found = await loadSales(db, workspaceId, counted.filter(stillWon).map((l) => l.id));
  // Janela explícita: pedido fechado mais de N dias depois da entrada do lead não conta para a origem.
  // Fica marcado à parte para não virar "perdido".
  let outsideWindow = 0;
  const leads = counted.map((l) => {
    if (!stillWon(l) || found.get(l.id)?.cancelled) return { ...l, won_at: null, outside_window: false };
    const late = windowDays !== null && Date.parse(l.won_at!) - Date.parse(l.created_at) > windowDays * 86_400_000;
    if (late) outsideWindow++;
    return late ? { ...l, won_at: null, outside_window: true } : { ...l, outside_window: false };
  });
  const sales: Map<string, Sale> | null = can.finance ? found : null;
  const monthlyCosts = await fetchAll<{ channel: string; monthly_cost_cents: number }>((a, b) =>
    table("channel_configs", "channel,monthly_cost_cents").order("id").range(a, b));
  const days = Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86_400_000) + 1;
  return { can, untouched, outsideWindow, leads, ...buildReport({ leads, sales, spend, monthlyCosts, days }) };
}
