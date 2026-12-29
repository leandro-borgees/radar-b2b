/**
 * De onde veio cada valor do rascunho (0064). Interno: fica na linha de custos, nunca no item público.
 * O que não foi registrado aparece como "não registrada"; nada é deduzido comparando com o catálogo de hoje.
 */
import type { CostSource } from "@/modules/kits/costs";
import { COST_FIELDS, type Costs, type Item } from "./pricing";

export const SOURCE_LABEL = {
  catalogo: "catálogo", fornecedor: "custo de fornecedor", regra: "regra comercial", digitado: "digitado",
  kit: "composição do kit", atendimento: "atendimento", itens: "soma dos itens", itens_regra: "soma dos itens + taxa da regra",
  digitado_itens: "digitado + soma dos itens", digitado_regra: "digitado + taxa da regra",
} as const;
export type Source = keyof typeof SOURCE_LABEL;
export const sourceLabel = (s: Source | undefined) => (s ? SOURCE_LABEL[s] : "não registrada");

export const ITEM_FIELDS = ["description", "quantity", "unit_price_cents", "variant", "engraving"] as const;
type Field = (typeof ITEM_FIELDS)[number];
export type ItemCost = { from: "catalogo" | "fornecedor"; unit_cost_cents: number; supplier?: string; version?: number; min_quantity?: number };
export type ItemOrigin = Omit<Item, "description"> & { description?: string; from: Partial<Record<Field, Source>>; cost?: ItemCost };
export type TotalKey = keyof Costs | "freight_cents" | "discount_cents";
export type Origins = { items: ItemOrigin[]; totals: Partial<Record<TotalKey, Source>> };

export const costOrigin = (cents: number, source: CostSource | null): ItemCost => source
  ? { from: "fornecedor", unit_cost_cents: cents, supplier: source.supplier, version: source.version, min_quantity: source.min_quantity }
  : { from: "catalogo", unit_cost_cents: cents };

const sameItem = (a: { product_id?: string; description?: string }, b: { product_id?: string; description?: string }) =>
  a.product_id ? a.product_id === b.product_id : !b.product_id && a.description === b.description;

/** Descrição só é repetida no registro quando o item não tem vínculo com o catálogo. */
export const itemOrigin = (item: Item, from: ItemOrigin["from"], cost?: ItemCost): ItemOrigin => {
  const { description, ...rest } = item;
  return { ...rest, ...(item.product_id ? {} : { description }), from, ...(cost ? { cost } : {}) };
};

/** Registro que ainda descreve este item. Campo que mudou depois do registro fica sem origem. */
export function originOf(item: Item, origins: Origins | null | undefined) {
  const found = origins?.items?.find((o) => sameItem(item, o));
  const from = (f: Field) => (found && (f === "description" && found.product_id ? true : found[f] === item[f]) ? found.from[f] : undefined);
  return { from, cost: found?.quantity === item.quantity ? found.cost : undefined };
}

type Values = Partial<Record<TotalKey, number>>;

/** Rascunho salvo à mão: o que não mudou mantém a origem; o que mudou passa a ser "digitado". */
export function reviseOrigins(
  before: { items: Item[]; values: Values }, prior: Origins | null | undefined,
  after: { items: Item[]; values: Values }, keepCosts: boolean,
): Origins {
  const free = [...before.items];
  const items = after.items.map((item) => {
    const at = free.findIndex((o) => sameItem(item, o));
    const old = at < 0 ? undefined : free.splice(at, 1)[0];
    const known = old ? originOf(old, prior) : null;
    const from: ItemOrigin["from"] = {};
    for (const f of ITEM_FIELDS) {
      const source = old && old[f] === item[f] ? known!.from(f) : item[f] === "" ? undefined : "digitado";
      if (source) from[f] = source;
    }
    return itemOrigin(item, from, keepCosts && old?.quantity === item.quantity ? known?.cost : undefined);
  });
  const totals: Origins["totals"] = {};
  for (const key of [...COST_FIELDS.map(([k]) => k), "freight_cents", "discount_cents"] as TotalKey[]) {
    const value = after.values[key];
    if (value === undefined) continue;
    const source = before.values[key] === value ? prior?.totals?.[key] : "digitado";
    if (source) totals[key] = source;
  }
  return { items, totals };
}
