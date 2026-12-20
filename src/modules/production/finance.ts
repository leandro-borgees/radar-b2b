export const ENTRY_LABEL = {
  invoiced: "Faturado", received: "Recebido", cancellation: "Cancelamento", discount: "Desconto", realized_cost: "Custo realizado",
} as const;
export type EntryKind = keyof typeof ENTRY_LABEL;

type Version = { quote_id: string; status: string; total_cents: number; id: string };
type Order = { quote_version_id: string; status: string };
type Entry = { quote_id: string; kind: string; amount_cents: number };

/** Mantém separados: previsão, aprovado, produzido, faturado e recebido. */
export function summarize(versions: Version[], orders: Order[], entries: Entry[]) {
  const sum = (list: number[]) => list.reduce((s, n) => s + n, 0);
  const produced = new Set(orders.filter((o) => o.status === "shipped" || o.status === "delivered").map((o) => o.quote_version_id));
  const kind = (k: EntryKind) => sum(entries.filter((e) => e.kind === k).map((e) => e.amount_cents));
  const approved = versions.filter((v) => v.status === "approved");
  const invoiced = kind("invoiced"), received = kind("received"), cancelled = kind("cancellation"), discount = kind("discount");
  return {
    forecast: sum(versions.filter((v) => v.status === "published").map((v) => v.total_cents)),
    approved: sum(approved.map((v) => v.total_cents)),
    produced: sum(approved.filter((v) => produced.has(v.id)).map((v) => v.total_cents)),
    invoiced, received, cancelled, discount,
    open: Math.max(0, invoiced - cancelled - discount - received),
    realizedCost: kind("realized_cost"),
  };
}
