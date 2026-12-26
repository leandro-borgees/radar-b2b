/** Métricas por fonte e sugestão de novas fontes. Regras puras. */
import { normalizeName } from "@/modules/radar/match";

export type MetricSignal = { source_name: string; company_name: string; company_id: string | null; status: string; opportunity_id: string | null };
export type SourceMetric = {
  source: string; signals: number; companies: number; accepted: number; dismissed: number;
  contacts: number; opportunities: number; sales: number;
};

export function sourceMetrics(signals: MetricSignal[], contactsByCompany: Map<string, number>, won: Set<string>): SourceMetric[] {
  const groups = new Map<string, MetricSignal[]>();
  for (const s of signals) groups.set(s.source_name, [...(groups.get(s.source_name) ?? []), s]);
  return [...groups].map(([source, list]) => {
    const ids = new Set(list.flatMap((s) => (s.company_id ? [s.company_id] : [])));
    const opportunities = new Set(list.flatMap((s) => (s.opportunity_id ? [s.opportunity_id] : [])));
    return {
      source, signals: list.length,
      companies: new Set(list.map((s) => normalizeName(s.company_name))).size,
      accepted: list.filter((s) => s.status === "accepted").length,
      dismissed: list.filter((s) => s.status === "dismissed").length,
      contacts: [...ids].reduce((n, id) => n + (contactsByCompany.get(id) ?? 0), 0),
      opportunities: opportunities.size,
      sales: [...opportunities].filter((id) => won.has(id)).length,
    };
  }).sort((a, b) => b.accepted - a.accepted || b.signals - a.signals);
}

/** Redes sociais e buscadores não permitem coleta automática: nunca são sugeridos. */
const NOT_COLLECTABLE = /(^|\.)(facebook|instagram|linkedin|tiktok|x|twitter|youtube|google|whatsapp)\.(com|com\.br)$/;
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
/** false = rede social ou buscador. */
export const collectable = (url: string) => !NOT_COLLECTABLE.test(host(url));
export const sourceClass = (domain: string) =>
  /\.gov\.br$/.test(domain) ? "Órgão público" : /\.org(\.br)?$/.test(domain) ? "Associação ou entidade"
    : /\.edu\.br$/.test(domain) ? "Ensino" : "Site ou veículo (conferir)";

export type RunResults = { results: { url: string; companies?: string[] }[] };
export function suggestSources(runs: RunResults[], registered: (string | null)[], max = 10) {
  const known = new Set(registered.map((u) => host(u ?? "")));
  const found = new Map<string, { domain: string; url: string; uses: number }>();
  for (const r of runs) for (const hit of r.results) {
    const domain = host(hit.url), used = hit.companies?.length ?? 0;
    if (!domain || !used || known.has(domain) || NOT_COLLECTABLE.test(domain)) continue;
    const entry = found.get(domain) ?? { domain, url: hit.url, uses: 0 };
    entry.uses += used;
    found.set(domain, entry);
  }
  return [...found.values()].sort((a, b) => b.uses - a.uses).slice(0, max).map((s) => ({ ...s, kind: sourceClass(s.domain) }));
}
