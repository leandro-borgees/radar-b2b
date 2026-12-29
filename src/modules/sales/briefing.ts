/** Briefing -> opções. Tudo calculado no servidor a partir do catálogo; nenhum preço é criado por markup. */
import { unitCost, type CostSource } from "@/modules/kits/costs";
import { kindOf, kitItems, kitViability, tiersOf, viability, type CatalogProduct, type Rules, type Tier } from "@/modules/kits/rules";
import { breaches, matchPolicies, policyFloor } from "./margin-policy";
import { costOrigin, itemOrigin, type Origins, type Source } from "./origins";
import { addDays, COST_FIELDS, priceQuote, withFee, type Costs, type Item } from "./pricing";

/** Valores da proposta informados pelo operador; null = não informado. */
export type Extras = {
  freightCents: number; discountCents: number;
  engravingCostCents: number | null; packagingCostCents: number | null; freightCostCents: number | null;
};
export const NO_EXTRAS: Extras = { freightCents: 0, discountCents: 0, engravingCostCents: null, packagingCostCents: null, freightCostCents: null };
export type Briefing = { quantity: number; today: string; neededBy: string | null; rules: Rules; extras: Extras };
export type Kit = { id: string; name: string; occasion: string; tier: Tier; items: unknown; active: boolean };

export const floorBps = (...values: (number | null | undefined)[]) => Math.max(0, ...values.map((v) => v ?? 0));

/** Motivos que exigem a gestão. Vazio = pode publicar. */
export function approvalReasons(o: {
  priced: { total: number; marginBps: number }; minMarginBps: number; deliveryEstimate: string | null;
  neededBy?: string | null; leadDays?: number | null; today: string; pending?: string[] | null;
}): string[] {
  const reasons: string[] = [];
  if (o.pending?.length) {
    reasons.push(`custo não informado: ${o.pending.map((k) => COST_FIELDS.find(([f]) => f === k)?.[1] ?? k).join(", ")}`);
  }
  if (o.priced.total === 0 || o.priced.marginBps < o.minMarginBps) reasons.push("margem abaixo do mínimo");
  if (o.neededBy && (!o.deliveryEstimate || o.deliveryEstimate > o.neededBy)) reasons.push("entrega depois da data pedida");
  if (o.leadDays != null && o.deliveryEstimate && o.deliveryEstimate < addDays(o.today, o.leadDays)) reasons.push("entrega antes do prazo de produção");
  return reasons;
}

export type Option = {
  key: string; label: string; title: string; kind: "product" | "kit"; refId: string; quantity: number;
  items: Item[]; costs: Costs; minMarginBps: number; leadDays: number; deliveryEstimate: string;
  totalCents: number; costCents: number; marginBps: number; reasons: string[]; missingCosts: string[]; pending: (keyof Costs)[]; feeCents: number;
  /** Fornecedor e versão de cada custo que veio do cadastro por fornecedor. */
  costSources: CostSource[];
  /** Maior exigência entre o piso e as regras de margem que não dependem do cliente. */
  requiredBps: number;
  /** De onde veio cada valor (0064). Interno. */
  origins: Origins;
};
export type Excluded = { title: string; problems: string[] };

type Line = { product: CatalogProduct; quantity: number; unitPriceCents: number };

function assemble(base: Pick<Option, "key" | "label" | "title" | "kind" | "refId" | "quantity">, lines: Line[], lead: number,
  b: Briefing, engraving = "", variant = ""): Option {
  const x = b.extras;
  const items: Item[] = lines.map((l) => ({
    description: l.product.name, product_id: l.product.id, quantity: l.quantity, unit_price_cents: l.unitPriceCents,
    variant: l.product.variants.some((v) => v.name === variant) ? variant : "",
    engraving: l.product.engraving_types.includes(engraving) ? engraving : "",
  }));
  // Cada custo entra num só lugar: embalagem e serviço do catálogo não contam como insumo.
  const costOf = (kind: ReturnType<typeof kindOf>) => lines.filter((l) => kindOf(l.product) === kind)
    .reduce((s, l) => s + unitCost(l.product, l.quantity).cents! * l.quantity, 0);
  const packagingIsItem = lines.some((l) => kindOf(l.product) === "packaging");
  const packaging = x.packagingCostCents ?? (packagingIsItem ? 0 : null);
  const base_costs: Costs = {
    supply_cents: costOf("product"),
    engraving_cents: x.engravingCostCents ?? 0, other_direct_cents: costOf("service"),
    packaging_cents: (packaging ?? 0) + costOf("packaging"), freight_cost_cents: x.freightCostCents ?? 0,
  };
  const minMarginBps = floorBps(b.rules.min_margin_bps, ...lines.map((l) => l.product.commercial?.min_margin_bps));
  const gross = items.reduce((s, i) => s + i.quantity * i.unit_price_cents, 0) + x.freightCents - x.discountCents;
  const { costs, fee } = withFee(base_costs, Math.max(0, gross), b.rules.fee_bps);
  const priced = priceQuote({ items, freightCents: x.freightCents, discountCents: x.discountCents, costs, minMarginBps });
  const pending = ([["engraving_cents", x.engravingCostCents], ["packaging_cents", packaging], ["freight_cost_cents", x.freightCostCents]] as const)
    .filter(([, v]) => v === null).map(([k]) => k);
  const deliveryEstimate = addDays(b.today, lead);
  // Regras por segmento ou campanha dependem do cliente: o rascunho as confere em `policiesFor`.
  const rules = [...new Map(lines.flatMap((l) => l.product.marginRules ?? []).map((r) => [r.id, r])).values()];
  const matched = matchPolicies(rules, { segment: null, campaign: null, today: b.today }, items);
  const rule = breaches(matched, priced);
  const origins: Origins = {
    items: items.map((item, n) => {
      const cost = unitCost(lines[n].product, item.quantity);
      return itemOrigin(item, {
        description: "catalogo", quantity: base.kind === "kit" ? "kit" : "digitado", unit_price_cents: "catalogo",
        ...(item.variant ? { variant: "digitado" as const } : {}), ...(item.engraving ? { engraving: "digitado" as const } : {}),
      }, costOrigin(cost.cents!, cost.source));
    }),
    totals: {},
  };
  const has = (kind: ReturnType<typeof kindOf>) => lines.some((l) => kindOf(l.product) === kind);
  const total = (key: keyof Origins["totals"], source: Source | null) => { if (source) origins.totals[key] = source; };
  total("supply_cents", "itens");
  total("engraving_cents", x.engravingCostCents === null ? null : "digitado");
  total("other_direct_cents", fee ? (has("service") ? "itens_regra" : "regra") : has("service") ? "itens" : null);
  total("packaging_cents", x.packagingCostCents !== null ? (packagingIsItem ? "digitado_itens" : "digitado") : packagingIsItem ? "itens" : null);
  total("freight_cost_cents", x.freightCostCents === null ? null : "digitado");
  total("freight_cents", x.freightCents ? "digitado" : null);
  total("discount_cents", x.discountCents ? "digitado" : null);
  const missingCosts = ([["gravação", x.engravingCostCents], ["embalagem", packaging], ["frete", x.freightCostCents]] as const)
    .filter(([, v]) => v === null).map(([k]) => k);
  return {
    ...base, items, costs, minMarginBps, leadDays: lead, deliveryEstimate, missingCosts, pending, feeCents: fee,
    totalCents: priced.total, costCents: priced.cost, marginBps: priced.marginBps,
    costSources: lines.flatMap((l) => unitCost(l.product, l.quantity).source ?? []),
    requiredBps: policyFloor(minMarginBps, matched), origins,
    reasons: [...approvalReasons({ priced, minMarginBps, deliveryEstimate, neededBy: b.neededBy, leadDays: lead, today: b.today }),
      ...(rule ? [rule.reason] : [])],
  };
}

/** Desconto maior que o valor derruba só esta opção, não a lista. */
function attempt(title: string, build: () => Option): Option | Excluded {
  try {
    return build();
  } catch (e) {
    return { title, problems: [(e as Error).message] };
  }
}

export type Choice = { engraving?: string; variant?: string };

export function productOption(p: CatalogProduct, b: Briefing, label: string, choice: Choice = {}, quantity = b.quantity): Option | Excluded {
  const v = viability(p, { quantity, today: b.today, neededBy: b.neededBy, rules: b.rules });
  const problems = [...v.problems];
  if (unitCost(p, quantity).cents === null) problems.push("custo não informado");
  if (problems.length) return { title: p.name, problems };
  return attempt(p.name, () => assemble({ key: `p:${p.id}:${quantity}`, label, title: p.name, kind: "product", refId: p.id, quantity },
    [{ product: p, quantity, unitPriceCents: v.unitPriceCents! }], v.lead!, b, choice.engraving, choice.variant));
}

export function kitOption(kit: Kit, products: CatalogProduct[], b: Briefing, label: string): Option | Excluded {
  const list = kitItems(kit.items);
  const v = kitViability(list, products, { quantity: b.quantity, today: b.today, neededBy: b.neededBy, rules: b.rules });
  const lines = list.flatMap((i) => {
    const product = products.find((p) => p.id === i.product_id);
    return product ? [{ product, perKit: i.per_kit }] : [];
  });
  const problems = [...v.problems, ...lines.filter((l) => unitCost(l.product, l.perKit * b.quantity).cents === null).map((l) => `${l.product.name}: custo não informado`)];
  if (problems.length) return { title: kit.name, problems };
  return attempt(kit.name, () => assemble({ key: `k:${kit.id}:${b.quantity}`, label, title: kit.name, kind: "kit", refId: kit.id, quantity: b.quantity },
    lines.map((l) => {
      const quantity = l.perKit * b.quantity;
      return { product: l.product, quantity, unitPriceCents: viability(l.product, { quantity, today: b.today, rules: b.rules }).unitPriceCents! };
    }), v.lead!, b));
}

export const isOption = (o: Option | Excluded): o is Option => "items" in o;

/** Itens cuja soma passa do estoque INFORMADO. Estoque não informado não é falta; serviço não tem estoque. */
export function stockWarnings(items: { product_id?: string | null; quantity: number }[], products: CatalogProduct[]): string[] {
  const asked = new Map<string, number>();
  for (const i of items) if (i.product_id) asked.set(i.product_id, (asked.get(i.product_id) ?? 0) + i.quantity);
  return [...asked].flatMap(([id, quantity]) => {
    const p = products.find((x) => x.id === id);
    const stock = p && kindOf(p) !== "service" ? p.supply?.stock_quantity ?? null : null;
    return stock !== null && quantity > stock ? [`${p!.name}: estoque insuficiente (${stock} un. informadas para ${quantity} no orçamento)`] : [];
  });
}

/**
 * Alternativas reais por preço: a mais barata, a do meio e a mais cara entre os produtos viáveis da
 * mesma categoria (ou de todo o catálogo, sem produto escolhido). Com menos de três, mostra só as que há.
 */
export function rangeOptions(products: CatalogProduct[], b: Briefing, categoryId: string | null, choice: Choice = {}) {
  const viable = products.filter((p) => kindOf(p) === "product" && (!categoryId || p.category_id === categoryId))
    .map((p) => productOption(p, b, "", choice)).filter(isOption)
    .filter((o) => !b.neededBy || o.deliveryEstimate <= b.neededBy)
    .sort((a, c) => a.totalCents - c.totalCents);
  if (!viable.length) return [];
  const n = viable.length;
  const picks: [number, string][] = n === 1 ? [[0, "Única viável"]] : n === 2 ? [[0, "Econômica"], [1, "Premium"]]
    : [[0, "Econômica"], [Math.floor((n - 1) / 2), "Intermediária"], [n - 1, "Premium"]];
  return picks.map(([i, label]) => ({ ...viable[i], label }));
}

/** A quantidade pedida e as próximas faixas de preço, para comparar custo e prazo. */
export function quantityOptions(p: CatalogProduct, b: Briefing, choice: Choice = {}) {
  const next = tiersOf(p.commercial?.price_tiers).map((t) => t.min_quantity).filter((q) => q > b.quantity).slice(0, 2);
  return [b.quantity, ...next].map((q) => productOption(p, b, q === b.quantity ? "Pedido" : "Outra quantidade", choice, q));
}
