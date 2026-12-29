/** Comparação entre compras importadas e vendas do Radar, usada por retenção e por memória da empresa. */
import { fold } from "@/modules/radar/match";

const DAY = 86400000;
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

export type Purchase = { companyId: string; on: string; item: string; amountCents: number | null;
  marginCents: number | null; quantity: number | null; eventName: string | null; artReference: string | null };

/** Venda já entregue pelo Radar (uma versão de orçamento, somando seus pedidos). */
export type Sale = { companyId: string; items: string[]; quantity: number | null; amountCents: number | null;
  orderedOn: string; deliveredOn: string };

/**
 * O mesmo pedido pode estar na planilha importada e nas entregas do Radar.
 * `same`: certeza (empresa, item, quantidade e valor iguais, data dentro do pedido, par único): conta só a do Radar.
 * `doubts`: parecido, mas sem certeza: as duas continuam contando e uma pessoa confere.
 * Os números são posições em `past` e `sales`.
 */
export function matchImported(past: Purchase[], sales: Sale[]) {
  const norm = (v: string) => fold(v).replace(/\s+/g, " ").trim();
  const near = (p: Purchase, s: Sale, slack: number) =>
    p.companyId === s.companyId && p.on >= addDays(s.orderedOn, -slack) && p.on <= addDays(s.deliveredOn, slack);
  const sameItem = (p: Purchase, s: Sale) => s.items.some((i) => norm(i) === norm(p.item));
  const equal = (a: number | null, b: number | null) => a !== null && b !== null && a === b;
  const exact = past.flatMap((p, i) => sales.flatMap((s, j) =>
    near(p, s, 7) && sameItem(p, s) && equal(p.quantity, s.quantity) && equal(p.amountCents, s.amountCents) ? [{ past: i, sale: j }] : []));
  const same = exact.filter((m) => exact.filter((o) => o.past === m.past || o.sale === m.sale).length === 1);
  const doubts = past.flatMap((p, i) => sales.flatMap((s, j) =>
    !same.some((m) => m.past === i || m.sale === j) && near(p, s, 30)
      && (sameItem(p, s) || equal(p.amountCents, s.amountCents) || equal(p.quantity, s.quantity)) ? [{ past: i, sale: j }] : []));
  return { same, doubts };
}
