/** Resultado de um conjunto de oportunidades pela mesma regra de pedido válido do painel. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks, fetchAll } from "./fetch";
import { isOrder, type Opp } from "./metrics";
import { loadExclusions, loadSales } from "./sales";

export type Outcome = { leads: number; quotes: number; orders: number; revenueCents: number };

export async function outcomeOf(db: SupabaseClient, ws: string, ids: string[]): Promise<Outcome> {
  const unique = [...new Set(ids)];
  if (!unique.length) return { leads: 0, quotes: 0, orders: 0, revenueCents: 0 };
  const rows: (Opp & { stage_id: string })[] = [], quoted = new Set<string>();
  for (const part of chunks(unique)) {
    rows.push(...await fetchAll<Opp & { stage_id: string }>((a, b) => db.from("opportunities")
      .select("id,title,created_at,qualified_at,won_at,attributed_origin,loss_reason,stage_id")
      .eq("workspace_id", ws).in("id", part).order("id").range(a, b)));
    for (const q of await fetchAll<{ id: string; opportunity_id: string }>((a, b) =>
      db.from("quotes").select("id,opportunity_id").eq("workspace_id", ws).in("opportunity_id", part).order("id").range(a, b))) {
      quoted.add(q.opportunity_id);
    }
  }
  const stages = await fetchAll<{ id: string; kind: string }>((a, b) =>
    db.from("funnel_stages").select("id,kind").eq("workspace_id", ws).order("id").range(a, b));
  const kinds = new Map(stages.map((s) => [s.id, s.kind]));
  const { ids: excluded } = await loadExclusions(db, ws);
  const valid = rows.filter((r) => !excluded.has(r.id)).map((r) => ({ ...r, stage_kind: kinds.get(r.stage_id) ?? null }));
  const sales = await loadSales(db, ws, valid.map((o) => o.id));
  const orders = valid.filter((o) => isOrder(o, sales));
  return {
    leads: valid.length, quotes: valid.filter((o) => quoted.has(o.id)).length, orders: orders.length,
    revenueCents: orders.reduce((t, o) => t + (sales.get(o.id)?.netCents ?? 0), 0),
  };
}
