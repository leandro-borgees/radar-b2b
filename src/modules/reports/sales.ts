/** Leitura compartilhada de oportunidades e vendas: o painel e a meta usam os mesmos números. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks, fetchAll } from "./fetch";
import { saleFrom, type Opp, type Sale } from "./metrics";

/** Migração 0030 ainda não aplicada (Postgres direto ou cache de esquema do PostgREST). */
export const missingTable = (e: { code?: string; message: string }) =>
  e.code === "42P01" || e.code === "PGRST205" || /relation .* does not exist|could not find the table/i.test(e.message);

export const EXCLUSION_REASON = { test: "Teste", simulation: "Simulação", duplicate: "Duplicado" } as const;

/** Pedidos marcados como teste, simulação ou duplicata. Sem a tabela, nada é excluído e `available` é falso. */
export async function loadExclusions(db: SupabaseClient, ws: string) {
  const ids = new Map<string, keyof typeof EXCLUSION_REASON>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("revenue_exclusions").select("opportunity_id,reason")
      .eq("workspace_id", ws).order("opportunity_id").range(from, from + 999);
    if (error) {
      if (missingTable(error)) return { ids, available: false };
      throw new Error(error.message);
    }
    for (const r of data ?? []) ids.set(String(r.opportunity_id), r.reason as keyof typeof EXCLUSION_REASON);
    if ((data?.length ?? 0) < 1000) return { ids, available: true };
  }
}

/** Oportunidades com o tipo da etapa atual, sem as excluídas. `filter` é a expressão do `.or()`. */
export async function loadOpportunities(db: SupabaseClient, ws: string, filter: string) {
  const rows = await fetchAll<Opp & { stage_id: string }>((a, b) => db.from("opportunities")
    .select("id,title,created_at,qualified_at,won_at,attributed_origin,loss_reason,stage_id")
    .eq("workspace_id", ws).or(filter).order("id").range(a, b));
  const stages = await fetchAll<{ id: string; kind: string }>((a, b) =>
    db.from("funnel_stages").select("id,kind").eq("workspace_id", ws).order("id").range(a, b));
  const kinds = new Map(stages.map((s) => [s.id, s.kind]));
  const exclusions = await loadExclusions(db, ws);
  const opps: Opp[] = [], excluded: Opp[] = [];
  for (const r of rows) (exclusions.ids.has(r.id) ? excluded : opps).push({ ...r, stage_kind: kinds.get(r.stage_id) ?? null });
  return { opps, excluded, exclusions };
}

/** Venda por oportunidade: versão aprovada mais recente de cada orçamento, líquida de cancelamento e desconto. */
export async function loadSales(db: SupabaseClient, ws: string, opportunityIds: string[]) {
  type Q = { id: string; opportunity_id: string };
  type V = { id: string; quote_id: string; total_cents: number; version: number };
  type E = { quote_id: string; kind: string; amount_cents: number };
  type C = NonNullable<Parameters<typeof saleFrom>[2]> & { quote_version_id: string };
  const table = (name: string, cols: string) => db.from(name).select(cols).eq("workspace_id", ws);
  const quotes: Q[] = [], versions: V[] = [], entries: E[] = [];
  for (const ids of chunks(opportunityIds))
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
  // Um orçamento conta uma vez; uma oportunidade pode ter vários.
  const latest = new Map<string, V>();
  for (const v of versions) if (v.version > (latest.get(v.quote_id)?.version ?? 0)) latest.set(v.quote_id, v);
  const sales = new Map<string, Sale>();
  for (const q of quotes) {
    const v = latest.get(q.id);
    if (!v) continue;
    const s = saleFrom(q.opportunity_id, Number(v.total_cents), costs.get(v.id) ?? null, entries.filter((e) => e.quote_id === q.id));
    const prev = sales.get(q.opportunity_id);
    if (!prev) { sales.set(q.opportunity_id, s); continue; }
    const netCents = prev.netCents + s.netCents;
    sales.set(q.opportunity_id, { opportunityId: q.opportunity_id, netCents,
      costCents: s.costCents === null || prev.costCents === null ? null : s.costCents + prev.costCents,
      ...(netCents === 0 && (s.cancelled || prev.cancelled) ? { cancelled: true } : {}) });
  }
  return sales;
}
