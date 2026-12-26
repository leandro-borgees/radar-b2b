/** Estatística, experimentos e simulador (sem banco). */
export const MIN_SAMPLE = 30;

/** Intervalo de Wilson de 95% para uma proporção; null sem amostra. */
export function wilson(k: number, n: number, z = 1.96): [number, number] | null {
  if (n <= 0) return null;
  const p = k / n, d = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

export const DIMENSIONS = {
  cohort: "Coorte (mês de entrada)", origin: "Origem atribuída", channel: "Canal do primeiro contato", source: "Fonte do evento ou link", campaign: "Campanha",
  leadTime: "Antecedência até a data", stage: "Etapa do funil (hoje)", strategy: "Estratégia (pesos do score usados)", experiment: "Experimento e variante", segment: "Segmento", signal: "Sinal",
  scoreClass: "Classe de score", product: "Produto (maior item cotado)", region: "Região", owner: "Responsável",
  agent: "Agente de IA registrado", skill: "Skill usada (qualificação ou proposta)",
} as const;
export type Dimension = keyof typeof DIMENSIONS;

/** Uma linha por oportunidade: cada dimensão tem um único valor, sem dupla atribuição. */
export type Fact = { id: string; createdOn: string; qualified: boolean; proposal: boolean; won: boolean; lost: boolean;
  valueCents: number | null; aiAssisted: boolean } & Record<Dimension, string | null>;

export type Metric = { key: string; n: number; qualified: number; proposal: number; won: number; lost: number;
  winRate: number; interval: [number, number]; valueCents: number | null; valued: number; insufficient: boolean };

export function group(facts: Fact[], key: (f: Fact) => string | null) {
  const map = new Map<string, Fact[]>();
  const without: Fact[] = [];
  for (const f of facts) {
    const k = key(f);
    if (k === null) without.push(f);
    else (map.get(k) ?? map.set(k, []).get(k)!).push(f);
  }
  const metric = ([k, list]: [string, Fact[]]): Metric => {
    const count = (p: (f: Fact) => boolean) => list.filter(p).length;
    const won = count((f) => f.won), valued = list.filter((f) => f.won && f.valueCents !== null);
    return { key: k, n: list.length, qualified: count((f) => f.qualified), proposal: count((f) => f.proposal), won,
      lost: count((f) => f.lost), winRate: won / list.length, interval: wilson(won, list.length)!,
      valueCents: valued.length ? valued.reduce((t, f) => t + f.valueCents!, 0) : null, valued: valued.length,
      insufficient: list.length < MIN_SAMPLE };
  };
  const rows = [...map].map(metric).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
  const missing = without.length;
  // Fica fora de `rows`: o grupo sem dado aparece na tela, mas não vira sugestão.
  return { rows, total: facts.length, missing, missingRate: facts.length ? missing / facts.length : null,
    absent: missing ? metric(["Dado ausente", without]) : null };
}

// Experimentos
function hash(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  // Mistura final: sem ela o resto da divisão fica enviesado.
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
/** Mesma oportunidade, experimento e versão dão sempre a mesma variante. */
export const assignVariant = (experimentId: string, version: number, opportunityId: string, variants: string[]) =>
  variants[hash(`${experimentId}:${version}:${opportunityId}`) % variants.length];

export function experimentResult(variants: string[], assignments: { variant: string; success: boolean }[], minSample: number) {
  const rows = variants.map((variant) => {
    const mine = assignments.filter((a) => a.variant === variant);
    const k = mine.filter((a) => a.success).length;
    return { variant, n: mine.length, successes: k, rate: mine.length ? k / mine.length : null, interval: wilson(k, mine.length) };
  });
  if (rows.some((r) => r.n < minSample)) return { rows, verdict: `Amostra insuficiente (mínimo de ${minSample} por variante).`, winner: null };
  const [best, ...rest] = [...rows].sort((a, b) => b.rate! - a.rate!);
  const clear = rest.every((r) => best.interval![0] > r.interval![1]);
  return { rows, winner: clear ? best.variant : null,
    verdict: clear ? `"${best.variant}" ficou acima das demais sem sobreposição dos intervalos.` : "Inconclusivo: os intervalos se sobrepõem." };
}

// Sugestões reproduzíveis: só grupos com amostra mínima cujo intervalo não encosta na taxa geral.
export type Proposal = { area: "icp" | "sources" | "score_weights"; before: unknown; after: unknown; reason: string };
export function suggest(facts: Fact[], current: { segments: string[] }): Proposal[] {
  if (!facts.length) return [];
  const overall = facts.filter((f) => f.won).length / facts.length;
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const why = (label: string, m: Metric) =>
    `${label} "${m.key}": ${m.won} ganhas em ${m.n} (intervalo ${pct(m.interval[0])} a ${pct(m.interval[1])}); geral ${pct(overall)} em ${facts.length}. Associação, não causa.`;
  const out: Proposal[] = [];
  for (const m of group(facts, (f) => f.segment).rows) {
    if (!m.insufficient && m.interval[0] > overall && !current.segments.includes(m.key)) {
      out.push({ area: "icp", before: { segments: current.segments }, after: { segments: [...current.segments, m.key] }, reason: why("Priorizar o segmento", m) });
    }
  }
  for (const m of group(facts, (f) => f.origin).rows) {
    if (m.insufficient || (m.interval[0] <= overall && m.interval[1] >= overall)) continue;
    const action = m.interval[0] > overall ? "priorizar" : "revisar";
    out.push({ area: "sources", before: { origin: m.key }, after: { origin: m.key, action }, reason: why(`Origem a ${action}`, m) });
  }
  const classes = new Map(group(facts, (f) => f.scoreClass).rows.map((m) => [m.key, m]));
  const a = classes.get("A"), c = classes.get("C");
  if (a && c && !a.insufficient && !c.insufficient && a.winRate <= c.winRate) {
    out.push({ area: "score_weights", before: {}, after: { review: true },
      reason: `Classe A ganhou ${pct(a.winRate)} (n=${a.n}) e classe C ${pct(c.winRate)} (n=${c.n}): o score não está separando. Revisar pesos.` });
  }
  return out;
}

// Simulador
export const DEFAULT_SCENARIO = { approaches: 50, qualification: 24, proposal: 67, close: 25, ticket: 2000, margin: 30, expenses: 0, cac: 0 };
export type Scenario = typeof DEFAULT_SCENARIO;
export const SCENARIO_LABEL: Record<keyof Scenario, string> = {
  approaches: "Empresas abordadas por semana", qualification: "Qualificadas (% das abordadas)", proposal: "Com proposta (% das qualificadas)",
  close: "Fechamento (% das propostas)", ticket: "Ticket médio (R$)", margin: "Margem de contribuição (%)",
  expenses: "Despesas fixas por semana (R$)", cac: "Custo de aquisição por cliente (R$)",
};
export function scenario(q: Record<string, unknown>): Scenario {
  const out = { ...DEFAULT_SCENARIO };
  for (const key of Object.keys(out) as (keyof Scenario)[]) {
    const raw = q[key];
    if (typeof raw !== "string" || !raw.trim()) continue;
    const v = Number(raw.replace(",", "."));
    if (!Number.isFinite(v) || v < 0) continue;
    out[key] = Math.min(v, ["qualification", "proposal", "close", "margin"].includes(key) ? 100 : 1e9);
  }
  return out;
}
/** Valores semanais em reais. Lucro = contribuição menos aquisição e despesas informadas, antes de impostos não incluídos. */
export function simulate(s: Scenario) {
  const qualified = s.approaches * s.qualification / 100, proposals = qualified * s.proposal / 100;
  const sales = proposals * s.close / 100, revenue = sales * s.ticket, contribution = revenue * s.margin / 100;
  const acquisition = sales * s.cac;
  return { qualified, proposals, sales, revenue, contribution, acquisition, profit: contribution - acquisition - s.expenses };
}

const RATES = ["qualification", "proposal", "close"] as const;
export type Rate = (typeof RATES)[number];
export type HistoryRate = { value: number; n: number; interval: [number, number] };

/** Taxas do histórico, em %. null quando a etapa não tem a amostra mínima. */
export function historyRates(facts: Fact[]): Record<Rate, HistoryRate | null> {
  const rate = (base: Fact[], hit: (f: Fact) => boolean): HistoryRate | null => {
    if (base.length < MIN_SAMPLE) return null;
    const k = base.filter(hit).length, [lo, hi] = wilson(k, base.length)!;
    return { value: (k / base.length) * 100, n: base.length, interval: [lo * 100, hi * 100] };
  };
  return {
    qualification: rate(facts, (f) => f.qualified),
    proposal: rate(facts.filter((f) => f.qualified), (f) => f.proposal),
    close: rate(facts.filter((f) => f.proposal), (f) => f.won),
  };
}

/** Sensibilidade: lucro com as três taxas juntas no limite inferior, na premissa e no superior. */
export function sensitivity(s: Scenario, history: Partial<Record<Rate, HistoryRate | null>> = {}) {
  const at = (side: 0 | 1) => {
    const out = { ...s };
    for (const k of RATES) {
      const h = history[k];
      // Com histórico, a amplitude do intervalo de 95%; sem ele, variação arbitrária de 20%.
      const spread = h ? h.interval[side] - h.value : s[k] * (side ? 0.2 : -0.2);
      out[k] = Math.min(100, Math.max(0, s[k] + spread));
    }
    return simulate(out);
  };
  return { low: at(0), base: simulate(s), high: at(1) };
}

// Simulador reverso: da meta que falta até leads por dia. Centavos inteiros e pontos-base, para cima em cada etapa.
export type Reverse = { orders: number; proposals: number; leads: number; leadsPerDay: number | null; proposalsPerDay: number | null };
export function reverseSimulate(i: { gapCents: number; ticketCents: number | null; proposalToOrderBps: number | null;
  leadToProposalBps: number | null; businessDays: number }): Reverse | { error: string } {
  const whole = (v: number | null, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
    Number.isSafeInteger(v) && v! >= min && v! <= max;
  if (!whole(i.gapCents, 0) || !whole(i.businessDays, 0)) return { error: "Meta restante ou dias úteis inválidos." };
  // Meta batida: nada a pedir, mesmo sem premissas.
  if (i.gapCents === 0) {
    const none = i.businessDays ? 0 : null;
    return { orders: 0, proposals: 0, leads: 0, leadsPerDay: none, proposalsPerDay: none };
  }
  if (!whole(i.ticketCents, 1)) return { error: "Informe o ticket médio (maior que zero)." };
  if (!whole(i.proposalToOrderBps, 1, 10_000)) return { error: "Informe a taxa de proposta para pedido (acima de 0% até 100%)." };
  if (!whole(i.leadToProposalBps, 1, 10_000)) return { error: "Informe a taxa de lead para proposta (acima de 0% até 100%)." };
  const orders = Math.ceil(i.gapCents / i.ticketCents);
  const proposals = Math.ceil((orders * 10_000) / i.proposalToOrderBps);
  const leads = Math.ceil((proposals * 10_000) / i.leadToProposalBps);
  const perDay = (n: number) => (i.businessDays ? Math.ceil(n / i.businessDays) : null);
  return { orders, proposals, leads, leadsPerDay: perDay(leads), proposalsPerDay: perDay(proposals) };
}

/** [acertos, base] da janela recente e da anterior. Só há gargalo se os intervalos de 95% não se tocam. */
export type StageSample = { stage: string; recent: [number, number]; baseline: [number, number] };
export function findBottlenecks(stages: StageSample[]) {
  return stages.flatMap(({ stage, recent, baseline }) => {
    if (recent[1] < MIN_SAMPLE || baseline[1] < MIN_SAMPLE) return [];
    const now = wilson(...recent)!, before = wilson(...baseline)!;
    if (now[1] >= before[0]) return [];
    return [{ stage, recent, baseline, note: `Hipótese a investigar: a conversão "${stage}" caiu (${recent[0]} de ${recent[1]} agora, `
      + `${baseline[0]} de ${baseline[1]} antes). Os dados mostram onde, não a causa.` }];
  });
}
