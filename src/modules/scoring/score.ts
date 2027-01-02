/**
 * Lead Score 0–100. Funções puras. Critério sem dado é "desconhecido" (null): não soma pontos
 * e reduz a cobertura. Zero só quando há informação confirmando que não atende.
 */
import { daysBetween, leadDays } from "@/modules/radar/deadline";

export const CRITERIA = ["intent", "icp", "timing", "value", "contact", "region"] as const;
export type Criterion = (typeof CRITERIA)[number];
export const CRITERION_LABEL: Record<Criterion, string> = {
  intent: "Intenção de compra", icp: "Adequação ao ICP", timing: "Prazo e viabilidade",
  value: "Potencial financeiro", contact: "Qualidade do contato", region: "Região estratégica",
};
export const DEFAULT_WEIGHTS: Record<Criterion, number> = { intent: 30, icp: 20, timing: 15, value: 15, contact: 15, region: 5 };

export type ScoreContact = {
  email: string | null; phone: string | null; whatsapp_permission: string;
  status?: string | null; kind?: string | null; validation_level?: string | null;
};
export type ScoreInput = {
  signal: string; signalQuality: string;
  segment: string | null; city: string | null; state: string | null; zone: string | null; neighborhood: string | null;
  enrichmentStatus: string | null;
  desiredDelivery: string | null; eventStart: string | null; viabilityNote: string | null;
  estimatedValueCents: number | null;
  /** Contatos ligados à oportunidade ou à empresa, já sem os bloqueados. */
  contacts: ScoreContact[];
  /** Bloqueios apurados fora (descadastro, supressão, carteira protegida, triagem). */
  blocks: string[];
};
export type ScoreSettings = {
  score_weights?: Record<string, unknown> | null; segments?: string[] | null; regions?: string[] | null;
  priority_zones?: string[] | null; target_ticket_cents?: number | null;
};
export type Line = { key: Criterion; label: string; weight: number; points: number | null; reason: string };
export type Score = {
  score: number; scoreClass: "A" | "B" | "C" | null; coverage: number; blocks: string[]; lines: Line[];
};

export function weights(raw: Record<string, unknown> | null | undefined): Record<Criterion, number> {
  const w = Object.fromEntries(CRITERIA.map((k) => {
    const v = Number(raw?.[k] ?? DEFAULT_WEIGHTS[k]);
    return [k, Number.isFinite(v) && v >= 0 ? v : DEFAULT_WEIGHTS[k]];
  })) as Record<Criterion, number>;
  return CRITERIA.some((k) => w[k] > 0) ? w : { ...DEFAULT_WEIGHTS };
}

export const classOf = (score: number) => (score >= 75 ? "A" : score >= 50 ? "B" : "C") as "A" | "B" | "C";

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const listed = (list: string[], value: string | null) =>
  !!value && list.some((x) => { const a = fold(x), b = fold(value); return !!a && (a === b || b.includes(a)); });

type Verdict = [ratio: number | null, reason: string];

function intent(i: ScoreInput): Verdict {
  const base: Record<string, [number, string]> = {
    quote_received: [1, "pediu cotação"], confirmed_interest: [0.8, "interesse confirmado"],
    public_request: [0.7, "pedido público"], observed_participation: [0.35, "apenas participação observada"],
  };
  const found = base[i.signal];
  if (!found) return [null, "sinal não informado"];
  const q = i.signalQuality === "high" ? 1 : i.signalQuality === "low" ? 0.7 : 0.85;
  return [found[0] * q, `${found[1]}; qualidade ${i.signalQuality === "high" ? "alta" : i.signalQuality === "low" ? "baixa" : "média"}`];
}
function icp(i: ScoreInput, s: ScoreSettings): Verdict {
  if (!s.segments?.length) return [null, "segmentos do ICP não configurados"];
  if (!i.segment) return [null, "segmento da empresa não informado"];
  return listed(s.segments, i.segment) ? [1, `segmento ${i.segment} está no ICP`] : [0, `segmento ${i.segment} fora do ICP`];
}
function timing(i: ScoreInput, rules: Record<string, unknown>, today: string): Verdict {
  const target = i.desiredDelivery || (i.eventStart && i.eventStart >= today ? i.eventStart : null);
  if (!target) return [null, "sem data de entrega ou de evento futuro"];
  const left = daysBetween(today, target.slice(0, 10)), { total } = leadDays(rules);
  if (i.viabilityNote?.startsWith("Inviável")) return [0, "parecer registrado: inviável"];
  if (left >= total + 7) return [1, `${left} dias disponíveis, ciclo de ${total}`];
  if (left >= total) return [0.67, `prazo justo: ${left} dias, ciclo de ${total}`];
  if (i.viabilityNote?.startsWith("Viável")) return [0.67, "prazo curto, mas há parecer de viabilidade"];
  return [0, `prazo menor que o ciclo estimado: ${left} dias de ${total}`];
}
function value(i: ScoreInput, s: ScoreSettings): Verdict {
  if (i.estimatedValueCents == null) return [null, "valor estimado não informado"];
  if (!s.target_ticket_cents) return [null, "ticket alvo não configurado"];
  const r = Math.min(1, i.estimatedValueCents / s.target_ticket_cents);
  return [r, `valor informado equivale a ${Math.round(r * 100)}% do ticket alvo (limitado a 100%)`];
}
function contact(i: ScoreInput): Verdict {
  const usable = i.contacts.filter((c) => !["invalid", "outdated", "ineligible"].includes(c.status ?? "") && (c.email || c.phone));
  if (!usable.length) {
    return i.contacts.length || ["not_found", "complete"].includes(i.enrichmentStatus ?? "")
      ? [0, "nenhum contato utilizável encontrado"] : [null, "contato ainda não pesquisado"];
  }
  const best = Math.max(...usable.map((c) => {
    if (c.validation_level === "human" || c.kind === "decision_maker") return 1;
    if (c.email && c.phone) return 0.8;
    return c.status === "validated" ? 0.7 : 0.5;
  }));
  return [best, best === 1 ? "decisor ou contato confirmado" : best >= 0.7 ? "contato com e-mail e telefone ou validado" : "contato não confirmado"];
}
function region(i: ScoreInput, s: ScoreSettings): Verdict {
  const wanted = [...(s.priority_zones ?? []), ...(s.regions ?? [])];
  if (!wanted.length) return [null, "regiões estratégicas não configuradas"];
  const places = [i.zone, i.neighborhood, i.city, i.state].filter(Boolean) as string[];
  if (!places.length) return [null, "localização da empresa não informada"];
  const hit = places.find((p) => wanted.some((w) => fold(w) === fold(p)));
  return hit ? [1, `atua em ${hit}`] : [0, "fora das regiões estratégicas"];
}

export function computeScore(input: ScoreInput, settings: ScoreSettings, rules: Record<string, unknown>, today: string): Score {
  const w = weights(settings.score_weights);
  const verdicts: Record<Criterion, Verdict> = {
    intent: intent(input), icp: icp(input, settings), timing: timing(input, rules, today),
    value: value(input, settings), contact: contact(input), region: region(input, settings),
  };
  const lines = CRITERIA.map((key): Line => {
    const [ratio, reason] = verdicts[key];
    return { key, label: CRITERION_LABEL[key], weight: w[key], points: ratio === null ? null : Math.round(ratio * w[key] * 10) / 10, reason };
  });
  const total = lines.reduce((a, l) => a + l.weight, 0);
  // Desconhecido (points null) não soma E não entra no denominador: só reduz coverage, nunca o score
  // em si — uma oportunidade forte num único critério conhecido (ex.: intenção confirmada) não deve
  // ser rebaixada só porque contato, ICP ou região ainda não foram apurados.
  const covered = lines.reduce((a, l) => a + (l.points === null ? 0 : l.weight), 0);
  const score = covered ? Math.round((lines.reduce((a, l) => a + (l.points ?? 0), 0) / covered) * 100) : 0;
  const coverage = Math.round((covered / total) * 100);

  const blocks = [...input.blocks];
  if (input.viabilityNote?.startsWith("Inviável")) blocks.push("Inviável pelo parecer registrado");
  if (input.desiredDelivery && input.desiredDelivery.slice(0, 10) < today) blocks.push("Prazo de entrega já passou");
  return { score, scoreClass: blocks.length ? null : classOf(score), coverage, blocks, lines };
}

/** Reaplica outros pesos sobre as linhas já gravadas (offline, sem banco): mesma fração de atendimento por critério. */
export function rescoreLines(lines: Line[], raw: Record<string, unknown>): number | null {
  const w = weights(raw);
  // Critério que tinha peso zero não guardou a fração: não há como recalcular com peso novo.
  if (lines.some((l) => !l.weight && w[l.key] > 0 && l.points !== null)) return null;
  // Mesma regra de computeScore: desconhecido não entra no denominador.
  const covered = lines.reduce((a, l) => a + (l.points !== null ? w[l.key] : 0), 0);
  return covered ? Math.round((lines.reduce((a, l) => a + (l.weight && l.points !== null ? (l.points / l.weight) * w[l.key] : 0), 0) / covered) * 100) : null;
}
