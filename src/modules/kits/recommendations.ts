/** Registro da recomendação, conversão em cotação (uma vez) e resultado. O servidor sempre recalcula. */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { opportunityBlocked } from "@/modules/crm/protection";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { isOrder, saleFrom } from "@/modules/reports/metrics";
import { loadOpportunities, loadSales, missingTable } from "@/modules/reports/sales";
import { createOptionVersion } from "@/modules/sales/quoting";
import { loadCatalog } from "./catalog";
import { unitCost } from "./costs";
import { ENGINE_VERSION, evaluateKit, type Evaluated, type KitRequest } from "./configure";
import type { KitItem } from "./rules";

const CLAIM_MS = 5 * 60_000;
export const UNAVAILABLE = "Aplique a migração 0036 para registrar recomendações de kit.";
export type Choice = {
  workspaceId: string; opportunityId: string; items: KitItem[]; request: KitRequest; billedBy: string; quoteDays: number;
};
type Row = { id: string; quote_id: string | null };

async function prepare(db: SupabaseClient, c: Choice) {
  const opp = await db.from("opportunities").select("company_id,contact_id")
    .eq("workspace_id", c.workspaceId).eq("id", c.opportunityId).maybeSingle();
  if (opp.error) throw new Error(opp.error.message);
  if (!opp.data) return { error: "Oportunidade não encontrada." };
  if (await opportunityBlocked(db, c.workspaceId, c.opportunityId)) {
    return { error: "Carteira protegida ou em triagem: bloqueado até a gestão liberar." };
  }
  const products = await loadCatalog(db, c.workspaceId);
  const result = evaluateKit(c.items, products, c.request);
  if (!result.ok) return { error: `${result.problems.join(", ")}.` };
  const e = result.value;
  const evidence = e.items.map((i, n) => {
    const p = products.find((x) => x.id === i.product_id)!;
    const cost = unitCost(p, e.option.items[n].quantity);
    return { product_id: p.id, code: p.code, name: p.name, per_kit: i.per_kit, unit_price_cents: e.option.items[n].unit_price_cents,
      cost_cents: cost.cents, reviewed_at: p.commercial!.reviewed_at,
      ...(cost.source ? { supplier: cost.source.supplier, cost_version: cost.source.version } : {}) };
  });
  const { rules: _rules, ...brief } = c.request;
  void _rules;
  const row = {
    workspace_id: c.workspaceId, opportunity_id: c.opportunityId, company_id: opp.data.company_id, contact_id: opp.data.contact_id,
    brief, total_cents: e.option.totalCents,
    snapshot: { engine: ENGINE_VERSION, evidence, cost_cents: e.option.costCents, margin_bps: e.option.marginBps,
      delivery_estimate: e.option.deliveryEstimate, over_budget_cents: e.overBudgetCents, unknowns: e.unknowns },
    // Só o reenvio idêntico (pedido do dia, itens, preços e custos) é a mesma recomendação.
    dedupe_key: createHash("sha256").update(JSON.stringify([c.opportunityId, brief, c.billedBy,
      evidence.map((x) => [x.product_id, x.per_kit, x.unit_price_cents, x.cost_cents]).sort()])).digest("hex"),
  };
  return { evaluated: e, row };
}

/** Grava (ou reaproveita) a recomendação. `null` = tabela ainda não existe. */
async function upsert(db: SupabaseClient, row: Record<string, unknown>): Promise<Row | null> {
  const inserted = await db.from("kit_recommendations").insert(row).select("id,quote_id").single();
  if (!inserted.error) return inserted.data as Row;
  if (missingTable(inserted.error)) return null;
  if (inserted.error.code !== "23505") throw new Error(inserted.error.message);
  const found = await db.from("kit_recommendations").select("id,quote_id")
    .eq("workspace_id", row.workspace_id as string).eq("dedupe_key", row.dedupe_key as string).single();
  if (found.error) throw new Error(found.error.message);
  return found.data as Row;
}

export async function saveRecommendation(db: SupabaseClient, c: Choice): Promise<{ id: string } | { error: string }> {
  const ready = await prepare(db, c);
  if ("error" in ready) return { error: ready.error! };
  const row = await upsert(db, ready.row);
  return row ? { id: row.id } : { error: UNAVAILABLE };
}

export async function convertRecommendation(db: SupabaseClient, c: Choice):
  Promise<{ quoteId: string; already: boolean; evaluated?: Evaluated } | { error: string; quoteId?: string }> {
  const ready = await prepare(db, c);
  if ("error" in ready) return { error: ready.error! };
  const saved = await upsert(db, ready.row);
  if (saved?.quote_id) return { quoteId: saved.quote_id, already: true };
  const mark = async (patch: Record<string, unknown>) => {
    if (!saved) return;
    const r = await db.from("kit_recommendations").update(patch).eq("workspace_id", c.workspaceId).eq("id", saved.id);
    if (r.error) throw new Error(r.error.message);
  };
  if (saved) {
    // Só um envio do formulário ganha o direito de criar o orçamento; reserva abandonada expira.
    const stale = new Date(Date.now() - CLAIM_MS).toISOString();
    const claim = await db.from("kit_recommendations").update({ converting_at: new Date().toISOString() })
      .eq("workspace_id", c.workspaceId).eq("id", saved.id).or(`converting_at.is.null,converting_at.lt.${stale}`).select("id");
    if (claim.error) throw new Error(claim.error.message);
    if (!claim.data?.length) return { error: "Esta recomendação já está sendo convertida. Confira as cotações." };
  }
  const { option } = ready.evaluated;
  let made;
  try {
    made = await createOptionVersion(db, {
      workspaceId: c.workspaceId, opportunityId: c.opportunityId, billedBy: c.billedBy, option, neededBy: c.request.neededBy,
      freightCents: c.request.extras.freightCents, discountCents: c.request.extras.discountCents,
      today: c.request.today, quoteDays: c.quoteDays,
    });
  } catch (e) {
    await mark({ converting_at: null });
    throw e;
  }
  await mark("error" in made ? { converting_at: null } : { quote_id: made.quoteId, quote_version_id: made.versionId });
  if ("error" in made) return made;
  return { quoteId: made.quoteId, already: false, evaluated: ready.evaluated };
}

/**
 * Recomendado não é vendido: venda é a cotação com versão aprovada e valor líquido (regra de `loadSales`).
 * `null` = tabela ainda não existe.
 */
export async function loadKitMetrics(db: SupabaseClient, ws: string) {
  const probe = await db.from("kit_recommendations").select("id").eq("workspace_id", ws).limit(1);
  if (probe.error) {
    if (missingTable(probe.error)) return null;
    throw new Error(probe.error.message);
  }
  type Rec = { id: string; opportunity_id: string; company_id: string | null; quote_id: string | null; quote_version_id: string | null;
    snapshot: { evidence: { name: string }[] } };
  const recs = await fetchAll<Rec>((a, b) => db.from("kit_recommendations")
    .select("id,opportunity_id,company_id,quote_id,quote_version_id,snapshot").eq("workspace_id", ws).order("id").range(a, b));
  const quoted = recs.filter((r) => r.quote_id);
  // Mesma regra dos relatórios: ganha e não perdida, reaberta, cancelada, de teste ou duplicada.
  const { opps } = await loadOpportunities(db, ws, "won_at.gte.1970-01-01T00:00:00Z");
  const wanted = new Set(quoted.map((r) => r.opportunity_id));
  const mine = opps.filter((o) => wanted.has(o.id));
  const bySales = await loadSales(db, ws, mine.map((o) => o.id));
  const orders = new Set(mine.filter((o) => isOrder(o, bySales)).map((o) => o.id));
  // Venda do kit só quando a própria versão gerada por ele foi aceita.
  const candidates = quoted.filter((r) => orders.has(r.opportunity_id) && r.quote_version_id);
  type V = { id: string; total_cents: number; status: string };
  type C = NonNullable<Parameters<typeof saleFrom>[2]> & { quote_version_id: string };
  type E = { quote_id: string; kind: string; amount_cents: number };
  const versions: V[] = [], costs: C[] = [], entries: E[] = [];
  for (const ids of chunks(candidates.map((r) => r.quote_version_id!))) {
    versions.push(...await fetchAll<V>((a, b) => db.from("quote_versions").select("id,total_cents,status")
      .eq("workspace_id", ws).in("id", ids).eq("status", "approved").order("id").range(a, b)));
    costs.push(...await fetchAll<C>((a, b) => db.from("quote_version_costs")
      .select("quote_version_id,supply_cents,engraving_cents,other_direct_cents,packaging_cents,freight_cost_cents")
      .eq("workspace_id", ws).in("quote_version_id", ids).order("quote_version_id").range(a, b)));
  }
  for (const ids of chunks(candidates.map((r) => r.quote_id!))) {
    entries.push(...await fetchAll<E>((a, b) => db.from("finance_entries").select("quote_id,kind,amount_cents")
      .eq("workspace_id", ws).in("quote_id", ids).order("id").range(a, b)));
  }
  const sold = [], valid = [];
  for (const r of candidates) {
    const v = versions.find((x) => x.id === r.quote_version_id);
    if (!v) continue;
    const sale = saleFrom(r.opportunity_id, Number(v.total_cents), costs.find((c) => c.quote_version_id === v.id) ?? null,
      entries.filter((e) => e.quote_id === r.quote_id));
    if (sale.cancelled || sale.netCents <= 0) continue;
    sold.push(r);
    valid.push(sale);
  }
  const net = valid.reduce((s, v) => s + v.netCents, 0);
  const costed = valid.filter((v) => v.costCents !== null);
  const costedNet = costed.reduce((s, v) => s + v.netCents, 0);
  // Recompra = a mesma empresa com kit vendido em oportunidades diferentes.
  const companies = new Map<string, Set<string>>();
  for (const r of sold) {
    if (r.company_id) companies.set(r.company_id, (companies.get(r.company_id) ?? new Set()).add(r.opportunity_id));
  }
  const repeat = [...companies.values()].filter((o) => o.size > 1).length;
  const combos = new Map<string, number>();
  for (const r of sold) {
    const key = r.snapshot.evidence.map((e) => e.name).sort().join(" + ");
    combos.set(key, (combos.get(key) ?? 0) + 1);
  }
  return {
    recommended: recs.length, quoted: quoted.length, sold: sold.length,
    acceptanceBps: quoted.length ? Math.floor((sold.length * 10000) / quoted.length) : null,
    ticketCents: valid.length ? Math.round(net / valid.length) : null,
    itemsPerOrder: sold.length ? sold.reduce((s, r) => s + r.snapshot.evidence.length, 0) / sold.length : null,
    marginBps: costedNet ? Math.floor(((costedNet - costed.reduce((s, v) => s + v.costCents!, 0)) * 10000) / costedNet) : null,
    repeatCustomers: repeat,
    repurchaseBps: companies.size ? Math.floor((repeat * 10000) / companies.size) : null,
    combos: [...combos].sort((a, b) => b[1] - a[1]).slice(0, 3),
  };
}
