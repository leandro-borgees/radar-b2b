/**
 * Margem do catálogo ofertável antes de propor verba ou promoção, com as contas do motor de preço.
 * Considera o custo do produto e os tributos/taxas; gravação, embalagem e frete não estão no catálogo
 * e não entram (não valem zero). Custo desconhecido nunca libera desconto.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { floorBps } from "@/modules/sales/briefing";
import { maxDiscountCents } from "@/modules/sales/pricing";
import { loadCatalog } from "./catalog";
import { unitCost } from "./costs";
import { kindOf, tiersOf } from "./rules";

export type Outlook = {
  products: number;
  /** Sem custo ou sem faixa de preço. */
  unknown: number;
  belowFloor: number;
  /** Maior desconto que respeita o piso em todos os produtos e faixas; null = não calculável. */
  maxDiscountBps: number | null;
  /** Todo o catálogo considerado está abaixo do piso. */
  blocked: boolean;
  label: string;
};

export async function marginOutlook(db: SupabaseClient, ws: string, o: { categoryId?: string | null; slugs?: string[] } = {}): Promise<Outlook> {
  const published = await db.from("products").select("id,slug,category_id").eq("workspace_id", ws)
    .eq("published", true).eq("available", true).limit(1000);
  if (published.error) throw new Error(published.error.message);
  const space = await db.from("workspaces").select("commercial_rules").eq("id", ws).single();
  if (space.error) throw new Error(space.error.message);
  const rules = (space.data.commercial_rules ?? {}) as Record<string, number>;
  let list = published.data as { id: string; slug: string; category_id: string | null }[];
  if (o.categoryId) list = list.filter((p) => p.category_id === o.categoryId);
  // Endereço que não bate com nenhum produto: vale o catálogo inteiro.
  const named = list.filter((p) => o.slugs?.includes(p.slug));
  const ids = new Set((named.length ? named : list).map((p) => p.id));
  const items = (await loadCatalog(db, ws)).filter((p) => ids.has(p.id) && kindOf(p) === "product");

  let unknown = 0, belowFloor = 0, max: number | null = null;
  for (const p of items) {
    const tiers = tiersOf(p.commercial?.price_tiers);
    const costs = tiers.map((t) => unitCost(p, t.min_quantity).cents);
    if (!tiers.length || costs.some((c) => c === null)) { unknown++; continue; }
    const room = tiers.map((t, n) => {
      const cost = costs[n]!;
      const subtotal = t.min_quantity * t.unit_price_cents;
      const discount = maxDiscountCents({
        subtotal, freightCents: 0, costCents: cost * t.min_quantity, feeBps: rules.fee_bps ?? 0,
        minMarginBps: floorBps(rules.min_margin_bps, p.commercial?.min_margin_bps),
      });
      return discount === null || !subtotal ? null : Math.floor((discount * 10000) / subtotal);
    });
    if (room.some((r) => r === null)) belowFloor++;
    else max = Math.min(max ?? 10000, ...(room as number[]));
  }
  const known = items.length - unknown;
  const complete = items.length > 0 && !unknown && !belowFloor;
  const label = !known ? "margem não informada" : [
    unknown ? `margem não informada em ${unknown} de ${items.length} produto(s)` : "",
    belowFloor ? `${belowFloor} produto(s) abaixo do piso de margem` : "",
    complete ? "margem de produto dentro do piso (sem gravação, embalagem e frete)" : "",
  ].filter(Boolean).join("; ");
  return { products: items.length, unknown, belowFloor, maxDiscountBps: complete ? max : null, blocked: items.length > 0 && belowFloor === items.length, label };
}
