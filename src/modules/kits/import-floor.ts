/** Piso de margem na importação de preço: mesmas regras das cotações. Custo desconhecido não é zero. */
import { floorBps } from "@/modules/sales/briefing";
import { matchPolicies, policyFloor } from "@/modules/sales/margin-policy";
import { feeCents } from "@/modules/sales/pricing";
import { unitCost } from "./costs";
import type { Change } from "./enrich";
import { tierPrice, tiersOf, type CatalogProduct, type Commercial, type Rules } from "./rules";

const pct = (bps: number) => `${(bps / 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
const AFFECTS = ["price_tiers", "cost_cents", "min_margin_bps"];

/** Marca as linhas que mexem em preço, custo ou margem mínima. Sem faixa de preço não há o que conferir. */
export function checkFloor(changes: Change[], products: CatalogProduct[], rules: Rules, today: string): Change[] {
  return changes.map((change) => {
    const product = products.find((p) => p.id === change.productId);
    if (!product || !AFFECTS.some((k) => k in change.commercial)) return change;
    const commercial = { ...product.commercial, ...change.commercial } as Commercial;
    const tiers = tiersOf(commercial.price_tiers);
    if (!tiers.length) return change;
    const after = { ...product, commercial };
    const own = product.marginRules ?? [];
    // Onde preço, custo ou regra mudam de patamar.
    const quantities = [...new Set([...tiers.map((t) => t.min_quantity), ...own.flatMap((r) => r.min_quantity ?? []),
      ...(product.supplierCosts ?? []).map((c) => c.min_quantity)])].filter((q) => q >= tiers[0].min_quantity).sort((a, b) => a - b);
    const below: string[] = [];
    let unknown = false;
    for (const quantity of quantities) {
      const cost = unitCost(after, quantity).cents;
      if (cost === null) { unknown = true; continue; }
      const total = tierPrice(tiers, quantity)! * quantity;
      const margin = Math.floor(((total - cost * quantity - feeCents(total, rules.fee_bps)) * 10000) / total);
      // A planilha não baixa o próprio piso: vale a maior margem mínima entre a atual e a nova.
      const own_floor = Math.max(floorBps(rules.min_margin_bps, product.commercial?.min_margin_bps),
        floorBps(rules.min_margin_bps, commercial.min_margin_bps));
      const required = policyFloor(own_floor,
        matchPolicies(own, { segment: null, campaign: null, today }, [{ product_id: product.id, quantity }]));
      if (margin < required) below.push(`${quantity} un.: margem ${pct(margin)} (mínimo ${pct(required)})`);
    }
    return { ...change, floor: { below, unknown } };
  });
}
