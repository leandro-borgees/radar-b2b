/** Regras puras de preço, prazo e viabilidade. Campo não informado nunca vira zero. */
import type { SupplierCost } from "./costs";
import type { MarginPolicy } from "@/modules/sales/margin-policy";
import { addDays } from "@/modules/sales/pricing";

export type PriceTier = { min_quantity: number; unit_price_cents: number };
export type Commercial = {
  cost_cents: number | null; price_tiers: PriceTier[]; technique: string | null; supplier_lead_days: number | null;
  art_days: number | null; personalization_days: number | null; freight_note: string | null;
  min_margin_bps: number | null; conditions: string | null; reviewed_at: string | null;
};
/** Migração 0043. Embalagem e serviço são itens do catálogo, com preço e custo próprios. */
export type Supply = {
  kind: "product" | "packaging" | "service"; stock_quantity: number | null; stock_checked_on: string | null; size_label: string | null;
  /** Migração 0059: nota dada por uma pessoa. Ausente = não informada. */
  quality_grade?: number | null;
};
export const KINDS = { product: "Produto", packaging: "Embalagem", service: "Serviço ou montagem" } as const;
export const kindOf = (p: { supply?: Supply | null }) => p.supply?.kind ?? "product";

export type CatalogProduct = {
  id: string; name: string; code: string | null; category_id: string | null; description: string | null; material: string | null;
  photos: string[]; variants: { name: string }[]; engraving_types: string[]; min_quantity: number; available: boolean;
  commercial: Commercial | null;
  supply?: Supply | null;
  supplierCosts?: SupplierCost[];
  /** Regras de margem deste produto que não dependem do cliente (0056/0063). */
  marginRules?: MarginPolicy[];
  /** Produtos que não vão no mesmo kit (0059). */
  incompatible?: { id: string; reason: string }[];
};

/** Pares incompatíveis dentro do conjunto, uma vez cada. */
export function conflicts(ids: string[], products: CatalogProduct[]): string[] {
  return ids.flatMap((id, n) => {
    const p = products.find((x) => x.id === id);
    return ids.slice(n + 1).flatMap((other) => {
      const rule = p?.incompatible?.find((r) => r.id === other);
      return rule ? [`${p!.name} não combina com ${products.find((x) => x.id === other)?.name ?? "outro item"}: ${rule.reason}`] : [];
    });
  });
}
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
  // Serviço soma só a própria duração: arte, envio e folga já contam nos itens.
  const lead = kindOf(p) === "service" ? p.commercial?.supplier_lead_days ?? null : leadDays(p.commercial, w.rules);
  if (!p.available) problems.push("indisponível");
  const stock = kindOf(p) === "service" ? null : p.supply?.stock_quantity ?? null;
  if (stock !== null && w.quantity > stock) problems.push(`estoque insuficiente (${stock} un. para ${w.quantity})`);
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
  let unitCents = 0, late = false, lead = 0, assembly = 0;
  if (!items.length) problems.push("kit sem itens");
  problems.push(...conflicts(items.map((i) => i.product_id), products));
  for (const item of items) {
    const p = products.find((x) => x.id === item.product_id);
    if (!p) { problems.push("produto removido do catálogo"); continue; }
    const v = viability(p, { ...w, quantity: w.quantity * item.per_kit });
    problems.push(...v.problems.map((x) => `${p.name}: ${x}`));
    unitCents += (v.unitPriceCents ?? 0) * item.per_kit;
    // Montagem acontece depois que os itens chegam.
    if (kindOf(p) === "service") assembly += v.lead ?? 0;
    else lead = Math.max(lead, v.lead ?? 0);
    late ||= v.late;
  }
  lead += assembly;
  late ||= !!w.neededBy && addDays(w.today, lead) > w.neededBy;
  const ok = !problems.length;
  return { problems, late, unitCents: ok ? unitCents : null, lead: ok ? lead : null, viable: ok && !late };
}

/**
 * O que não está cadastrado e por isso não pode ser prometido ao cliente. Não impede o rascunho:
 * a publicação continua exigindo a confirmação humana de insumo e prazo.
 */
export function unknowns(items: KitItem[], products: CatalogProduct[], packagingInformed = false): string[] {
  const chosen = items.flatMap((i) => products.find((p) => p.id === i.product_id) ?? []);
  const goods = chosen.filter((p) => kindOf(p) !== "service");
  const out = goods.flatMap((p) => [
    ...(p.supply?.stock_quantity == null ? [`${p.name}: estoque não informado`] : []),
    ...(p.supply?.size_label ? [] : [`${p.name}: tamanho não informado`]),
  ]);
  // Só faz sentido perguntar quando há o que juntar num kit.
  if (goods.filter((p) => kindOf(p) === "product").length > 1) {
    if (!packagingInformed && !goods.some((p) => kindOf(p) === "packaging")) out.push("embalagem não informada");
    if (!chosen.some((p) => kindOf(p) === "service")) out.push("montagem não informada");
  }
  return out;
}
