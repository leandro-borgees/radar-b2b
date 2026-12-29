/** Leitura do catálogo com dados comerciais. Consultas separadas para poder testar contra o banco. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/modules/reports/fetch";
import { missingTable } from "@/modules/reports/sales";
import { activePolicies } from "@/modules/sales/margin-policy";
import type { SupplierCost } from "./costs";
import type { CatalogProduct, Commercial, Supply } from "./rules";

export const COMMERCIAL_COLUMNS =
  "product_id,cost_cents,price_tiers,technique,supplier_lead_days,art_days,personalization_days,freight_note,min_margin_bps,conditions,reviewed_at";
const PRODUCT_FIELDS = "id,name,code,category_id,description,material,photos,variants,engraving_types,min_quantity,available";

export async function loadCatalog(db: SupabaseClient, workspaceId: string): Promise<CatalogProduct[]> {
  const [products, commercials, supplies, costs, rules, policies] = await Promise.all([
    db.from("products").select(PRODUCT_FIELDS).eq("workspace_id", workspaceId).order("name").limit(1000),
    db.from("product_commercials").select(COMMERCIAL_COLUMNS).eq("workspace_id", workspaceId).limit(1000),
    // "*": a nota de qualidade (0059) entra quando a coluna existe.
    db.from("product_supply").select("*").eq("workspace_id", workspaceId).limit(1000),
    optional(() => fetchAll<SupplierCost & { product_id: string }>((a, b) => db.from("product_supplier_costs")
      .select("product_id,supplier,version,min_quantity,cost_cents,preferred,created_at").eq("workspace_id", workspaceId).order("id").range(a, b))),
    optional(() => fetchAll<{ product_a: string; product_b: string; reason: string }>((a, b) => db.from("kit_compatibility")
      .select("product_a,product_b,reason").eq("workspace_id", workspaceId).order("id").range(a, b))),
    activePolicies(db, workspaceId),
  ]);
  const standing = policies.filter((r) => r.segment === null && r.campaign === null);
  // Sem a migração 0043, estoque e tamanho ficam como não informados.
  if (supplies.error && !missingTable(supplies.error)) throw new Error(supplies.error.message);
  const supplyOf = new Map(((supplies.data ?? []) as unknown as (Supply & { product_id: string })[]).map((s) => [s.product_id, s]));
  if (products.error || commercials.error) throw new Error((products.error ?? commercials.error)!.message);
  const byProduct = new Map((commercials.data as unknown as (Commercial & { product_id: string })[]).map((c) => [c.product_id, c]));
  return (products.data as unknown as Omit<CatalogProduct, "commercial" | "supply">[]).map((p) => {
    const own = costs.filter((c) => c.product_id === p.id);
    const bad = rules.flatMap((r) => (r.product_a === p.id ? [{ id: r.product_b, reason: r.reason }]
      : r.product_b === p.id ? [{ id: r.product_a, reason: r.reason }] : []));
    const marginRules = standing.filter((r) => !r.product_id || r.product_id === p.id);
    return {
      ...(marginRules.length ? { marginRules } : {}),
      ...p, commercial: byProduct.get(p.id) ?? null, supply: supplyOf.get(p.id) ?? null,
      ...(own.length ? { supplierCosts: own } : {}), ...(bad.length ? { incompatible: bad } : {}),
    };
  });
}

/** Tabela da 0059 ausente = nada cadastrado. Outro erro de leitura aparece: custo e regra não somem em silêncio. */
async function optional<T>(read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (e) {
    const error = e as { message: string; code?: string };
    if (missingTable(error) || /relation .* does not exist|Could not find the table/i.test(error.message)) return [];
    throw e;
  }
}
