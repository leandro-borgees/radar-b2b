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

/**
 * Margem realizada de um orçamento: valor líquido menos os custos realizados lançados.
 * Sem custo realizado não há margem realizada (o previsto não serve de substituto).
 */
export function realizedMargin(totalCents: number, entries: { kind: string; amount_cents: number }[], budgetedCents = 0) {
  const of = (...kinds: string[]) => entries.filter((e) => kinds.includes(e.kind)).reduce((s, e) => s + Number(e.amount_cents), 0);
  const costCents = of("realized_cost"), netCents = totalCents - of("cancellation", "discount");
  if (!costCents || netCents <= 0) return null;
  // Realizado abaixo do previsto = lançamento ainda incompleto, não margem final.
  return { netCents, costCents, partial: costCents < budgetedCents, marginCents: netCents - costCents, marginBps: Math.floor(((netCents - costCents) * 10000) / netCents) };
}

type Due = Entry & { due_on?: string | Date | null };
const isoDay = (d: string | Date) => (d instanceof Date ? d.toISOString() : d).slice(0, 10);

/**
 * Recebimento atrasado por orçamento: faturado com vencimento anterior a hoje, menos o que já foi recebido,
 * cancelado ou descontado (abatidos primeiro dos vencimentos mais antigos). Sem vencimento não há atraso.
 */
export function overdueReceivables(entries: Due[], today: string) {
  const byQuote = new Map<string, Due[]>();
  for (const e of entries) (byQuote.get(e.quote_id) ?? byQuote.set(e.quote_id, []).get(e.quote_id)!).push(e);
  return [...byQuote].flatMap(([quoteId, list]) => {
    let covered = list.filter((e) => ["received", "cancellation", "discount"].includes(e.kind)).reduce((s, e) => s + Number(e.amount_cents), 0);
    let cents = 0, since = "";
    const due = list.filter((e) => e.kind === "invoiced" && e.due_on).map((e) => ({ day: isoDay(e.due_on!), cents: Number(e.amount_cents) }))
      .filter((e) => e.day < today).sort((a, b) => a.day.localeCompare(b.day));
    for (const d of due) {
      const paid = Math.min(covered, d.cents);
      covered -= paid;
      if (d.cents > paid) { cents += d.cents - paid; since ||= d.day; }
    }
    return cents ? [{ quoteId, cents, since }] : [];
  }).sort((a, b) => a.since.localeCompare(b.since));
}
