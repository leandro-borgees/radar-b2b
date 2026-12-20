import { toCents } from "@/lib/format";
import { microsToCents } from "./google";
import type { Channel } from "./spec";

export type Metric = {
  channel: Channel; campaign_external_id: string; creative_key: string; day: string; currency: string; timezone: string;
  cost_cents: number; impressions: number; clicks: number; source: "api" | "file" | "demo";
};

export const metricKey = (m: Pick<Metric, "channel" | "campaign_external_id" | "creative_key" | "day">) =>
  [m.channel, m.campaign_external_id, m.creative_key, m.day].join("|");
const campaignDay = (m: Metric) => [m.channel, m.campaign_external_id, m.day].join("|");

/** Mesma chave na mesma carga: vale a última (nunca soma em duplicidade). */
export const dedupeMetrics = (rows: Metric[]) => [...new Map(rows.map((r) => [metricKey(r), r])).values()];

/**
 * Reconcilia o detalhe por anúncio com o total da campanha: a diferença vira uma
 * linha com creative_key vazio ("não atribuído a anúncio").
 */
export function reconcile(ads: Metric[], campaigns: Metric[]) {
  const rows = dedupeMetrics(ads);
  const sums = new Map<string, { cost: number; imp: number; clk: number }>();
  for (const a of rows) {
    const s = sums.get(campaignDay(a)) ?? { cost: 0, imp: 0, clk: 0 };
    sums.set(campaignDay(a), { cost: s.cost + a.cost_cents, imp: s.imp + a.impressions, clk: s.clk + a.clicks });
  }
  const divergences: string[] = [];
  for (const c of dedupeMetrics(campaigns)) {
    const s = sums.get(campaignDay(c)) ?? { cost: 0, imp: 0, clk: 0 };
    const rest = { cost: c.cost_cents - s.cost, imp: c.impressions - s.imp, clk: c.clicks - s.clk };
    // 1 centavo de folga por arredondamento.
    if (rest.cost < -1 || rest.imp < 0 || rest.clk < 0)
      divergences.push(`${c.campaign_external_id} em ${c.day}: anúncios somam mais que a campanha`);
    if (rest.cost > 1 || rest.imp > 0 || rest.clk > 0) {
      rows.push({
        ...c, creative_key: "", cost_cents: Math.max(0, rest.cost),
        impressions: Math.max(0, rest.imp), clicks: Math.max(0, rest.clk),
      });
    }
  }
  return { rows, divergences };
}

export type GoogleRow = {
  campaign: { id: string }; adGroupAd?: { ad?: { id?: string } }; segments: { date: string };
  metrics: { costMicros?: string; impressions?: string; clicks?: string };
};
export const fromGoogle = (r: GoogleRow, currency: string, timezone: string): Metric => ({
  channel: "google_search", campaign_external_id: String(r.campaign.id), creative_key: String(r.adGroupAd?.ad?.id ?? ""),
  day: r.segments.date, currency, timezone, cost_cents: microsToCents(r.metrics.costMicros),
  impressions: Number(r.metrics.impressions ?? 0), clicks: Number(r.metrics.clicks ?? 0), source: "api",
});

export type MetaRow = {
  campaign_id: string; ad_id?: string; date_start: string; spend?: string; impressions?: string; clicks?: string;
  account_currency?: string; publisher_platform?: string;
};
export const fromMeta = (r: MetaRow, currency: string, timezone: string): Metric => ({
  channel: "instagram", campaign_external_id: r.campaign_id, creative_key: r.ad_id ?? "", day: r.date_start,
  currency: r.account_currency ?? currency, timezone, cost_cents: Math.round(Number(r.spend ?? 0) * 100),
  impressions: Number(r.impressions ?? 0), clicks: Number(r.clicks ?? 0), source: "api",
});

export function csvCells(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const first = clean.split("\n")[0];
  const sep = first.split(";").length > first.split(",").length ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (clean[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows.filter((r) => r.some((x) => x.trim()));
}

/** Colunas: data; campanha_id; custo; impressoes; cliques; criativo (opcional). */
export function parseMetricsCsv(text: string, opts: { channel: Channel; currency: string; timezone: string }) {
  const [head = [], ...body] = csvCells(text);
  const names = head.map((h) => h.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
  const col = (n: string) => names.indexOf(n);
  const rows: Metric[] = [];
  const errors: string[] = [];
  const missing = ["data", "campanha_id", "custo", "impressoes", "cliques"].filter((n) => col(n) < 0);
  if (missing.length) return { rows, errors: [`Colunas ausentes: ${missing.join(", ")}`] };
  body.forEach((r, i) => {
    const get = (n: string) => (r[col(n)] ?? "").trim();
    const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(get("data"));
    const day = br ? `${br[3]}-${br[2]}-${br[1]}` : get("data");
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
    const valid = parsed && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day);
    const cost = toCents(get("custo"));
    const int = (n: string) => (/^\d+$/.test(get(n)) ? Number(get(n)) : null);
    const imp = int("impressoes"), clk = int("cliques");
    if (!valid || !get("campanha_id") || cost === null || imp === null || clk === null) {
      errors.push(`Linha ${i + 2}: valores inválidos.`);
      return;
    }
    rows.push({
      ...opts, campaign_external_id: get("campanha_id"), creative_key: col("criativo") < 0 ? "" : get("criativo"),
      day, cost_cents: cost, impressions: imp, clicks: clk, source: "file",
    });
  });
  return { rows: dedupeMetrics(rows), errors };
}

export type Total = {
  channel: Channel; campaign: string; currency: string; cost: number; impressions: number; clicks: number; sources: string[];
};

/** Totais por canal, campanha e moeda (moedas diferentes nunca são somadas). */
export function summarize(rows: Omit<Metric, "creative_key" | "day" | "timezone">[]): Total[] {
  const out = new Map<string, Total>();
  for (const r of rows) {
    const k = `${r.channel}|${r.campaign_external_id}|${r.currency}`;
    const t = out.get(k) ?? {
      channel: r.channel, campaign: r.campaign_external_id, currency: r.currency, cost: 0, impressions: 0, clicks: 0, sources: [],
    };
    t.cost += Number(r.cost_cents);
    t.impressions += Number(r.impressions);
    t.clicks += Number(r.clicks);
    if (!t.sources.includes(r.source)) t.sources.push(r.source);
    out.set(k, t);
  }
  return [...out.values()].sort((a, b) => b.cost - a.cost);
}
