/** Regras puras de preço, prazo e viabilidade. Campo não informado nunca vira zero. */
import { addDays } from "@/modules/sales/pricing";

export type PriceTier = { min_quantity: number; unit_price_cents: number };
export type Commercial = {
  cost_cents: number | null; price_tiers: PriceTier[]; technique: string | null; supplier_lead_days: number | null;
  art_days: number | null; personalization_days: number | null; freight_note: string | null;
  min_margin_bps: number | null; conditions: string | null; reviewed_at: string | null;
};
export type CatalogProduct = {
  id: string; name: string; code: string | null; category_id: string | null; description: string | null; material: string | null;
  photos: string[]; variants: { name: string }[]; engraving_types: string[]; min_quantity: number; available: boolean;
  commercial: Commercial | null;
};
export type Rules = Record<string, number>;

export const TIERS = { economy: "Econômico", intermediate: "Intermediário", premium: "Premium" } as const;
export type Tier = keyof typeof TIERS;

export const tiersOf = (raw: unknown): PriceTier[] =>
  (Array.isArray(raw) ? raw : [])
    .map((t) => ({ min_quantity: Number(t?.min_quantity), unit_price_cents: Number(t?.unit_price_cents) }))
    .filter((t) => Number.isInteger(t.min_quantity) && t.min_quantity > 0 && Number.isInteger(t.unit_price_cents) && t.unit_price_cents > 0)
    .sort((a, b) => a.min_quantity - b.min_quantity);

/** Maior faixa que a quantidade alcança; abaixo da primeira não há preço. */
export const tierPrice = (tiers: PriceTier[], quantity: number) =>
  tiers.filter((t) => t.min_quantity <= quantity).at(-1)?.unit_price_cents ?? null;

/** Dias corridos até a entrega. Sem prazo do fornecedor não há estimativa. */
export function leadDays(c: Commercial | null, rules: Rules): number | null {
  if (c?.supplier_lead_days == null) return null;
  return c.supplier_lead_days + (c.art_days ?? rules.art_days ?? 0) + (c.personalization_days ?? rules.personalization_days ?? 0)
    + (rules.shipping_days ?? 0) + (rules.buffer_days ?? 0);
}

export type When = { quantity: number; today: string; neededBy?: string | null; rules: Rules };
export type Viability = { problems: string[]; late: boolean; unitPriceCents: number | null; lead: number | null; readyOn: string | null };

/** `problems` impede a oferta; `late` é exceção de prazo, que só a gestão libera. */
export function viability(p: CatalogProduct, w: When): Viability {
  const problems: string[] = [];
  const tiers = tiersOf(p.commercial?.price_tiers);
  const unitPriceCents = tierPrice(tiers, w.quantity);
  const lead = leadDays(p.commercial, w.rules);
  if (!p.available) problems.push("indisponível");
  if (!tiers.length) problems.push("preço não informado");
  else if (unitPriceCents === null) problems.push(`sem faixa de preço para ${w.quantity} un.`);
  if (w.quantity < p.min_quantity) problems.push(`abaixo da quantidade mínima (${p.min_quantity})`);
  if (lead === null) problems.push("prazo do fornecedor não informado");
  const readyOn = lead === null ? null : addDays(w.today, lead);
  return { problems, late: !!w.neededBy && !!readyOn && readyOn > w.neededBy, unitPriceCents, lead, readyOn };
}

export type KitItem = { product_id: string; per_kit: number };
export const kitItems = (raw: unknown): KitItem[] =>
  (Array.isArray(raw) ? raw : [])
    .map((i) => ({ product_id: String(i?.product_id ?? ""), per_kit: Number(i?.per_kit) }))
    .filter((i) => i.product_id && Number.isInteger(i.per_kit) && i.per_kit > 0);

/** `quantity` é o número de kits. O prazo é o do item mais demorado, não a soma. */
export function kitViability(items: KitItem[], products: CatalogProduct[], w: When) {
  const problems: string[] = [];
  let unitCents = 0, late = false, lead = 0;
  if (!items.length) problems.push("kit sem itens");
  for (const item of items) {
    const p = products.find((x) => x.id === item.product_id);
    if (!p) { problems.push("produto removido do catálogo"); continue; }
    const v = viability(p, { ...w, quantity: w.quantity * item.per_kit });
    problems.push(...v.problems.map((x) => `${p.name}: ${x}`));
    unitCents += (v.unitPriceCents ?? 0) * item.per_kit;
    lead = Math.max(lead, v.lead ?? 0);
    late ||= v.late;
  }
  const ok = !problems.length;
  return { problems, late, unitCents: ok ? unitCents : null, lead: ok ? lead : null, viable: ok && !late };
}
