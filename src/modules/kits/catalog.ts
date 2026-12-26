/** Leitura do catálogo com dados comerciais. Consultas separadas para poder testar contra o banco. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingTable } from "@/modules/reports/sales";
import type { CatalogProduct, Commercial, Supply } from "./rules";

export const COMMERCIAL_COLUMNS =
  "product_id,cost_cents,price_tiers,technique,supplier_lead_days,art_days,personalization_days,freight_note,min_margin_bps,conditions,reviewed_at";
const PRODUCT_FIELDS = "id,name,code,category_id,description,material,photos,variants,engraving_types,min_quantity,available";

export async function loadCatalog(db: SupabaseClient, workspaceId: string): Promise<CatalogProduct[]> {
  const [products, commercials, supplies] = await Promise.all([
    db.from("products").select(PRODUCT_FIELDS).eq("workspace_id", workspaceId).order("name").limit(1000),
    db.from("product_commercials").select(COMMERCIAL_COLUMNS).eq("workspace_id", workspaceId).limit(1000),
    db.from("product_supply").select("product_id,kind,stock_quantity,stock_checked_on,size_label").eq("workspace_id", workspaceId).limit(1000),
  ]);
  // Sem a migração 0043, estoque e tamanho ficam como não informados.
  if (supplies.error && !missingTable(supplies.error)) throw new Error(supplies.error.message);
  const supplyOf = new Map(((supplies.data ?? []) as unknown as (Supply & { product_id: string })[]).map((s) => [s.product_id, s]));
  if (products.error || commercials.error) throw new Error((products.error ?? commercials.error)!.message);
  const byProduct = new Map((commercials.data as unknown as (Commercial & { product_id: string })[]).map((c) => [c.product_id, c]));
  return (products.data as unknown as Omit<CatalogProduct, "commercial" | "supply">[]).map((p) => ({ ...p, commercial: byProduct.get(p.id) ?? null, supply: supplyOf.get(p.id) ?? null }));
}
