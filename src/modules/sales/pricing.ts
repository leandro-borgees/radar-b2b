import { toCents } from "@/lib/format";

/** Item visível ao cliente. Nunca acrescente custo aqui: vai para a proposta pública. */
export type Item = { description: string; variant: string; engraving: string; quantity: number; unit_price_cents: number };
export type Costs = {
  supply_cents: number; engraving_cents: number; other_direct_cents: number;
  packaging_cents: number; freight_cost_cents: number;
};
export const COST_FIELDS: [keyof Costs, string][] = [
  ["supply_cents", "Insumo"], ["engraving_cents", "Gravação"], ["other_direct_cents", "Outros diretos"],
  ["packaging_cents", "Embalagem"], ["freight_cost_cents", "Frete (custo)"],
];

export function priceQuote(input: { items: Item[]; freightCents: number; discountCents: number; costs: Costs; minMarginBps: number }) {
  const subtotal = input.items.reduce((s, i) => s + i.quantity * i.unit_price_cents, 0);
  const total = subtotal + input.freightCents - input.discountCents;
  if (total < 0) throw new Error("O desconto é maior que o valor da proposta.");
  const cost = COST_FIELDS.reduce((s, [k]) => s + input.costs[k], 0);
  const marginBps = total > 0 ? Math.max(-1_000_000, Math.floor(((total - cost) * 10000) / total)) : 0;
  return { subtotal, total, cost, marginBps, needsApproval: total === 0 || marginBps < input.minMarginBps };
}

export function money(input: string, label: string): number {
  if (!input.trim()) return 0;
  const cents = toCents(input);
  if (cents === null) throw new Error(`Valor inválido em ${label}.`);
  return cents;
}

/** Lê as linhas do formulário (item_desc_0, item_qty_0...). Linhas em branco são ignoradas. */
export function parseItems(get: (name: string) => string, rows: number): Item[] {
  const items: Item[] = [];
  for (let i = 0; i < rows; i++) {
    const description = get(`item_desc_${i}`).trim();
    if (!description) continue;
    const quantity = Number(get(`item_qty_${i}`));
    if (!Number.isInteger(quantity) || quantity <= 0) throw new Error(`Quantidade inválida no item "${description}".`);
    items.push({
      description, quantity,
      variant: get(`item_variant_${i}`).trim(),
      engraving: get(`item_engraving_${i}`).trim(),
      unit_price_cents: money(get(`item_price_${i}`), `preço de "${description}"`),
    });
  }
  return items;
}

/** Lista branca para a página do cliente: descarta qualquer campo extra gravado no item. */
export const publicItems = (raw: unknown): Item[] =>
  (Array.isArray(raw) ? raw : []).map((i: Partial<Item>) => ({
    description: String(i.description ?? ""), variant: String(i.variant ?? ""), engraving: String(i.engraving ?? ""),
    quantity: Number(i.quantity) || 0, unit_price_cents: Number(i.unit_price_cents) || 0,
  }));

export const PUBLIC_VERSION_COLUMNS = "id,version,status,items,freight_cents,discount_cents,total_cents,scope,delivery_estimate,valid_until";

export function addDays(isoDate: string, days: number) {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const forecastDays = (r: Record<string, number>) =>
  ["art_days", "supply_days", "personalization_days", "shipping_days", "buffer_days"].reduce((s, k) => s + (r[k] ?? 0), 0);
