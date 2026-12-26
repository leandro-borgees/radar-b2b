/** Custo por fornecedor, faixa de quantidade e versão (0059). Puro. Sem cadastro, vale o custo unitário do produto. */
export type SupplierCost = {
  supplier: string; version: number; min_quantity: number; cost_cents: number; preferred: boolean; created_at: string | Date;
};
export type CostSource = { product_id: string; supplier: string; version: number; min_quantity: number; unit_cost_cents: number };
type Costed = { id: string; commercial: { cost_cents: number | null } | null; supplierCosts?: SupplierCost[] };

/** Linhas da versão mais nova de cada fornecedor. */
export function currentCosts(rows: SupplierCost[]) {
  const latest = new Map<string, number>();
  for (const r of rows) latest.set(r.supplier, Math.max(latest.get(r.supplier) ?? 0, r.version));
  return rows.filter((r) => r.version === latest.get(r.supplier));
}

/**
 * Custo unitário para a quantidade pedida. Fornecedor preferencial (o marcado por último) manda;
 * sem ele, o maior custo aplicável, para nunca superestimar a margem. Faixa que não cobre = custo desconhecido.
 */
export function unitCost(p: Costed, quantity: number): { cents: number | null; source: CostSource | null } {
  if (!p.supplierCosts?.length) return { cents: p.commercial?.cost_cents ?? null, source: null };
  const current = currentCosts(p.supplierCosts);
  const preferred = current.filter((r) => r.preferred)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0]?.supplier;
  const applicable = [...new Set(current.map((r) => r.supplier))].filter((s) => !preferred || s === preferred).flatMap((s) => {
    const tier = current.filter((r) => r.supplier === s && r.min_quantity <= quantity).sort((a, b) => b.min_quantity - a.min_quantity)[0];
    return tier ? [tier] : [];
  }).sort((a, b) => Number(b.cost_cents) - Number(a.cost_cents));
  const r = applicable[0];
  return r ? {
    cents: Number(r.cost_cents),
    source: { product_id: p.id, supplier: r.supplier, version: r.version, min_quantity: r.min_quantity, unit_cost_cents: Number(r.cost_cents) },
  } : { cents: null, source: null };
}

/** "1:5,00; 100:4,50" -> faixas. Vazio ou ilegível é erro: custo nunca vira zero por engano. */
export function parseCostTiers(input: string, toCents: (v: string) => number | null) {
  const tiers = input.split(";").map((t) => t.trim()).filter(Boolean).map((t) => {
    const [q, v] = t.split(":").map((x) => x?.trim() ?? "");
    const min_quantity = Number(q), cost_cents = v ? toCents(v) : null;
    if (!Number.isInteger(min_quantity) || min_quantity < 1 || cost_cents === null || cost_cents < 0) {
      throw new Error(`Faixa de custo inválida: "${t}". Use quantidade:custo, por exemplo 100:4,50.`);
    }
    return { min_quantity, cost_cents };
  });
  if (!tiers.length) throw new Error("Informe ao menos uma faixa de custo.");
  if (new Set(tiers.map((t) => t.min_quantity)).size !== tiers.length) throw new Error("Há faixas de custo repetidas.");
  return tiers;
}
