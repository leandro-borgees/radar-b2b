/** Indicadores de aquisição. Puro. Valores em centavos; null = não disponível. */
import type { Sale } from "@/modules/reports/metrics";
import { classify } from "./channels";

export type Lead = {
  id: string; company_id: string | null; contact_id: string | null; qualified_at: string | null; won_at: string | null;
  attributed_origin: { channel?: string; campaign_id?: string; ad_id?: string; utm_source?: string; utm_medium?: string; utm_campaign?: string } | null;
  /** Canal do catálogo já definido pela interação (modelo de última interação). */
  channel_key?: string | null;
};

export type Touch = { opportunity_id: string; channel: string; origin: Lead["attributed_origin"]; occurred_at: string };
export type Model = "first" | "last";

/** Última interação até a venda (ou até agora). Sem interação registrada, fica a primeira origem. */
export function lastTouch<T extends Lead>(leads: T[], touches: Touch[]): { leads: T[]; untouched: number } {
  let untouched = 0;
  return {
    leads: leads.map((l) => {
      let best: Touch | null = null;
      for (const t of touches) {
        if (t.opportunity_id !== l.id || (l.won_at && Date.parse(t.occurred_at) > Date.parse(l.won_at))) continue;
        if (!best || Date.parse(t.occurred_at) > Date.parse(best.occurred_at)) best = t;
      }
      if (!best) { untouched++; return l; }
      return { ...l, attributed_origin: best.origin ?? {}, channel_key: best.channel };
    }),
    untouched,
  };
}
export type AdSpend = { channel: string; campaign_external_id: string; currency: string; cost_cents: number; source: string };

export type Indicators = {
  leads: number; qualified: number; won: number; customers: number;
  spendCents: number | null; adSpendCents: number | null; revenueCents: number | null; marginCents: number | null;
  cacCents: number | null; cplCents: number | null; cpqlCents: number | null;
  closeRate: number | null; roas: number | null; contributionCents: number | null;
  /** Por que alguma razão está indisponível. */
  gaps: string[];
};

const div = (a: number | null, b: number) => (a === null || !b ? null : a / b);
const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((t, x) => t + f(x), 0);

/**
 * `sales` null = sem permissão financeira. `adSpend`/`fixed` null = gasto não informado.
 * `matched` false = há leads que não dá para ligar ao gasto: razões de custo ficam indisponíveis.
 */
export function indicators(leads: Lead[], sales: Map<string, Sale> | null, adSpend: number | null,
  fixed: number | null, matched = true): Indicators {
  const won = leads.filter((l) => l.won_at);
  const customers = new Set(won.map((l) => l.company_id ?? l.contact_id ?? l.id)).size;
  const spend = adSpend === null && fixed === null ? null : (adSpend ?? 0) + (fixed ?? 0);
  const valued = sales ? won.flatMap((l) => sales.get(l.id) ?? []) : [];
  const complete = sales !== null && valued.length === won.length;
  const revenue = complete ? sum(valued, (s) => s.netCents) : null;
  const margin = complete && valued.every((s) => s.costCents !== null) ? sum(valued, (s) => s.netCents - s.costCents!) : null;
  const usable = matched ? spend : null;
  const round = (v: number | null) => (v === null ? null : Math.round(v));
  const noValue = won.length - won.filter((l) => sales?.has(l.id)).length;
  const noCost = valued.filter((s) => s.costCents === null).length;
  const gaps = [
    spend === null && "gasto não informado",
    !matched && "gasto não ligado a todos os leads",
    !leads.length && "nenhum lead",
    leads.length > 0 && !leads.some((l) => l.qualified_at) && "nenhum lead qualificado",
    !won.length && "nenhuma venda",
    sales === null && "sem permissão financeira",
    sales !== null && noValue > 0 && `${noValue} venda(s) sem proposta aprovada`,
    noCost > 0 && `${noCost} venda(s) sem custo`,
  ].filter((g): g is string => Boolean(g));
  return {
    gaps,
    leads: leads.length, qualified: leads.filter((l) => l.qualified_at).length, won: won.length, customers,
    spendCents: spend, adSpendCents: adSpend, revenueCents: revenue, marginCents: margin,
    cacCents: round(div(usable, customers)), cplCents: round(div(usable, leads.length)),
    cpqlCents: round(div(usable, leads.filter((l) => l.qualified_at).length)),
    closeRate: div(won.length, leads.length),
    roas: matched && revenue !== null && adSpend !== null ? div(revenue, adSpend) : null,
    contributionCents: margin === null || usable === null ? null : margin - usable,
  };
}

const PAID_CHANNEL: Record<string, string> = { google_search: "google_ads", instagram: "meta_ads" };
export const UNIDENTIFIED = "unidentified";
const PAID_ORIGIN: Record<string, string> = { google_ads: "google_ads", instagram_ads: "meta_ads", meta_ads: "meta_ads" };

export function buildReport(input: {
  leads: Lead[]; sales: Map<string, Sale> | null; spend: AdSpend[] | null;
  monthlyCosts: { channel: string; monthly_cost_cents: number }[]; days: number;
}) {
  // Demonstração e outras moedas nunca entram nas somas.
  const real = input.spend?.filter((s) => s.currency === "BRL" && s.source !== "demo") ?? [];
  const campaigns = new Set(real.map((s) => s.campaign_external_id));
  // Lead pago fica no canal que recebe o gasto, mesmo marcado como remarketing ou campanha comemorativa.
  const paidOf = (l: Lead) => PAID_ORIGIN[l.attributed_origin?.channel ?? ""] ??
    Object.values(PAID_CHANNEL).find((c) => c === l.channel_key);
  const channelOf = (l: Lead) => paidOf(l) ?? l.channel_key ?? classify(l.attributed_origin as never) ?? UNIDENTIFIED;
  // 0 é o padrão do banco: custo não informado. Mensalidade rateada em 30 dias.
  const fixed = new Map(input.monthlyCosts.filter((c) => Number(c.monthly_cost_cents) > 0)
    .map((c) => [c.channel, Math.round((Number(c.monthly_cost_cents) * input.days) / 30)]));
  const adOf = (rows: AdSpend[]) => (rows.length ? sum(rows, (s) => Number(s.cost_cents)) : null);
  const byChannel = new Map<string, { leads: Lead[]; spend: AdSpend[] }>();
  const at = (k: string) => byChannel.get(k) ?? byChannel.set(k, { leads: [], spend: [] }).get(k)!;
  for (const l of input.leads) at(channelOf(l)).leads.push(l);
  for (const s of real) at(PAID_CHANNEL[s.channel] ?? UNIDENTIFIED).spend.push(s);
  for (const k of fixed.keys()) at(k);
  // Canal pago com lead e sem mídia importada: gasto desconhecido, não zero. E o gasto da Meta é só
  // do Instagram: lead sem campanha reconhecida não pode dividir esse gasto.
  const missing = (channel: string, g: { leads: Lead[]; spend: AdSpend[] }) =>
    Object.values(PAID_CHANNEL).includes(channel) && g.leads.length > 0 && !g.spend.length;
  const matched = (channel: string, g: { leads: Lead[]; spend: AdSpend[] }) => !missing(channel, g) &&
    (channel !== "meta_ads" || g.leads.every((l) => campaigns.has(l.attributed_origin?.campaign_id ?? "")));
  const channels = [...byChannel].map(([channel, g]) => ({
    channel, unmatched: !matched(channel, g),
    ...indicators(g.leads, input.sales, adOf(g.spend), fixed.get(channel) ?? null, matched(channel, g)),
  })).sort((a, b) => (b.spendCents ?? 0) - (a.spendCents ?? 0) || b.leads - a.leads);

  const ids = new Set([...campaigns, ...input.leads.flatMap((l) => l.attributed_origin?.campaign_id ?? [])]);
  const byCampaign = [...ids].map((campaign) => ({
    campaign,
    ...indicators(input.leads.filter((l) => l.attributed_origin?.campaign_id === campaign), input.sales,
      adOf(real.filter((s) => s.campaign_external_id === campaign)), null),
  })).sort((a, b) => (b.adSpendCents ?? 0) - (a.adSpendCents ?? 0) || b.leads - a.leads);

  const knownAd = adOf(real);
  const allFixed = fixed.size ? sum([...fixed.values()], (v) => v) : null;
  const complete = channels.every((c) => !c.unmatched);
  const total = indicators(input.leads, input.sales, knownAd, allFixed, complete);
  // ROAS só com a receita dos leads pagos: indicação ou recompra não são retorno de mídia.
  const paid = indicators(input.leads.filter((l) => paidOf(l)), input.sales, knownAd, null, complete);
  return {
    channels, campaigns: byCampaign,
    total: { ...total, roas: paid.roas },
    demo: input.spend?.some((s) => s.source === "demo") ?? false,
    foreign: input.spend?.filter((s) => s.currency !== "BRL" && s.source !== "demo").length ?? 0,
  };
}

export const DEFINITIONS: [string, string][] = [
  ["Base", "Oportunidades criadas no período. Primeira interação: a origem atribuída (salvo correção da gestão). Última interação: a mais recente até a venda. Vendas dessas oportunidades contam mesmo que fechem depois."],
  ["Gasto", "Mídia importada em reais (sem demonstração) mais o custo mensal informado no canal, rateado em 30 dias."],
  ["CAC", "Gasto dividido por clientes distintos com venda fechada."],
  ["CPL", "Gasto dividido por leads (oportunidades)."],
  ["CPQL", "Gasto dividido por leads qualificados."],
  ["Fechamento", "Vendas fechadas divididas por leads."],
  ["ROAS", "Receita líquida (proposta aprovada menos cancelamentos e descontos) dos leads de anúncio dividida pelo gasto de mídia."],
  ["Contribuição", "Margem (receita menos custo orçado ou realizado) menos o gasto."],
  ["Não disponível", "Divisor zero, gasto não informado, venda sem valor ou custo, leads sem campanha reconhecida ou papel sem permissão."],
];
