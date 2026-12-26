/** Cálculos puros do painel. Valores em centavos. */
export type Spend = { channel: "google_search" | "instagram"; campaign_external_id: string; creative_key: string;
  day: string; currency: string; cost_cents: number; impressions: number; clicks: number; source: "api" | "file" | "demo" };
export type Opp = { id: string; title: string; created_at: string; qualified_at: string | null; won_at: string | null;
  attributed_origin: { channel?: string } | null; loss_reason?: string | null; stage_kind?: string | null };
export type Sale = { opportunityId: string; netCents: number; costCents: number | null; cancelled?: boolean };
export type Period = { from: string; to: string };

export const PAID: Record<string, Spend["channel"]> = { google_ads: "google_search", instagram_ads: "instagram", meta_ads: "instagram" };
export const channelOf = (o: Opp) => o.attributed_origin?.channel || "unknown";
/** Data AAAA-MM-DD no fuso da operação. */
export const localDay = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(iso));
export const within = (day: string, p: Period) => day >= p.from && day <= p.to;
export const rate = (part: number, total: number) => (total ? part / total : null);
export function median(values: number[]) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
/**
 * Pedido fechado válido (regra única do painel, do aprendizado e da meta): tem data de ganho, não virou
 * perda nem voltou para uma etapa em andamento (`won_at` não é apagado ao reabrir) e não foi todo cancelado.
 */
export const stillWon = (o: { won_at?: unknown; loss_reason?: unknown; stage_kind?: unknown }) =>
  !!o.won_at && !o.loss_reason && (!o.stage_kind || o.stage_kind === "won" || o.stage_kind === "repurchase");
export const isOrder = (o: Opp, sales: Map<string, Sale>) => stillWon(o) && !sales.get(o.id)?.cancelled;
const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((a, x) => a + f(x), 0);

/** Minutos entre a primeira mensagem recebida e a primeira resposta seguinte, por conversa. */
export function responseTimes(messages: { conversation_id: string; direction: string; created_at: string }[]) {
  const pending = new Map<string, number>(), done = new Set<string>(), out: number[] = [];
  for (const m of [...messages].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (done.has(m.conversation_id)) continue;
    const at = Date.parse(m.created_at);
    if (m.direction === "in") { if (!pending.has(m.conversation_id)) pending.set(m.conversation_id, at); }
    else if ((m.direction === "out" || m.direction === "manual_log") && pending.has(m.conversation_id)) {
      out.push((at - pending.get(m.conversation_id)!) / 60000);
      done.add(m.conversation_id);
    }
  }
  return { answered: out.length, unanswered: pending.size - out.length, medianMinutes: median(out) };
}

/** Só BRL entra nas somas; outras moedas são contadas à parte, sem conversão. */
export function spendBy(rows: Spend[], key: (r: Spend) => string) {
  const map = new Map<string, { key: string; costCents: number; impressions: number; clicks: number; demo: boolean }>();
  for (const r of rows.filter((x) => x.currency === "BRL")) {
    const k = key(r);
    const g = map.get(k) ?? { key: k, costCents: 0, impressions: 0, clicks: 0, demo: false };
    g.costCents += Number(r.cost_cents); g.impressions += Number(r.impressions); g.clicks += Number(r.clicks);
    g.demo ||= r.source === "demo";
    map.set(k, g);
  }
  return [...map.values()].sort((a, b) => b.costCents - a.costCents);
}

/**
 * Vendas que entram nas somas: todo ganho mantido. O cancelado vale zero de receita, mas o custo já
 * realizado continua pesando na margem (sem custo lançado, não entra).
 */
const moneyOf = (won: Opp[], sales: Map<string, Sale>) =>
  won.flatMap((o) => sales.get(o.id) ?? []).filter((s) => !s.cancelled || s.costCents !== null);

function saleTotals(sales: Sale[]) {
  const costed = sales.filter((s) => s.costCents !== null);
  return {
    closedCents: sum(sales, (s) => s.netCents),
    marginCents: costed.length ? sum(costed, (s) => s.netCents - s.costCents!) : null,
    withoutCost: sales.length - costed.length,
  };
}

/** Vendas fechadas no período (pela data do ganho), independente de quando o lead chegou. */
export function periodResult(opps: Opp[], sales: Map<string, Sale>, p: Period, tz: string) {
  const kept = opps.filter((o) => stillWon(o) && within(localDay(o.won_at!, tz), p));
  const won = kept.filter((o) => isOrder(o, sales));
  const withValue = won.flatMap((o) => sales.get(o.id) ?? []);
  const unattributed = won.filter((o) => channelOf(o) === "unknown");
  return {
    orders: won.length, withoutValue: won.length - withValue.length, ...saleTotals(moneyOf(kept, sales)),
    unattributedOrders: unattributed.length,
    unattributedCents: sum(unattributed.flatMap((o) => sales.get(o.id) ?? []), (s) => s.netCents),
  };
}

/**
 * Coorte por mês de entrada da oportunidade: a verba do mês é comparada apenas com a
 * margem das oportunidades pagas que entraram no mesmo mês (mesmo que fechem depois).
 */
export function cohorts(opps: Opp[], sales: Map<string, Sale>, spend: Spend[], p: Period, tz: string) {
  const months = new Map<string, { opps: Opp[]; spend: Spend[] }>();
  const at = (m: string) => months.get(m) ?? months.set(m, { opps: [], spend: [] }).get(m)!;
  for (const o of opps) {
    const day = localDay(o.created_at, tz);
    if (within(day, p)) at(day.slice(0, 7)).opps.push(o);
  }
  for (const s of spend) if (s.currency === "BRL" && within(s.day, p)) at(s.day.slice(0, 7)).spend.push(s);
  return [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, g]) => {
    const kept = g.opps.filter(stillWon);
    const won = kept.filter((o) => isOrder(o, sales));
    const paidWon = kept.filter((o) => PAID[channelOf(o)]);
    const paid = saleTotals(moneyOf(paidWon, sales));
    const spendCents = sum(g.spend, (s) => Number(s.cost_cents));
    // Sem valor ou custo em alguma venda paga, o resultado após mídia não é informado.
    const incomplete = paid.withoutCost > 0 || paidWon.some((o) => !sales.has(o.id));
    return {
      month, opportunities: g.opps.length, qualified: g.opps.filter((o) => o.qualified_at).length, won: won.length,
      ...saleTotals(moneyOf(kept, sales)),
      spendCents, demo: g.spend.some((s) => s.source === "demo"),
      afterMediaCents: incomplete ? null : (paid.marginCents ?? 0) - spendCents,
    };
  });
}

type Budget = { supply_cents: number; engraving_cents: number; other_direct_cents: number; packaging_cents: number; freight_cost_cents: number };
/**
 * Valor líquido = versão aprovada menos cancelamentos e descontos lançados.
 * Custo = o maior entre o orçado e o realizado lançado; null se não há nenhum.
 */
export function saleFrom(opportunityId: string, totalCents: number, budget: Budget | null,
  entries: { kind: string; amount_cents: number }[]): Sale {
  const of = (...kinds: string[]) => sum(entries.filter((e) => kinds.includes(e.kind)), (e) => Number(e.amount_cents));
  const budgeted = budget ? sum([budget.supply_cents, budget.engraving_cents, budget.other_direct_cents,
    budget.packaging_cents, budget.freight_cost_cents], Number) : 0;
  const cost = Math.max(budgeted, of("realized_cost"));
  const netCents = Math.max(0, totalCents - of("cancellation", "discount"));
  return { opportunityId, netCents, costCents: cost > 0 ? cost : null,
    ...(netCents === 0 && of("cancellation") > 0 ? { cancelled: true } : {}) };
}
