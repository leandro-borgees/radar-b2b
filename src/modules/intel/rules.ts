/** Regras puras do radar de intenção (sem banco), cobertas por tests/intel.test.ts. */
import { addDays, daysBetween, leadDays } from "@/modules/radar/deadline";
import { fold, matchCompany, normalizeDocument, normalizeName } from "@/modules/radar/match";
import { dedupeKey, FACT_LABEL, FACT_LEVELS, type Candidate, type FactLevel, type Kind } from "@/modules/signals/signal";

export { FACT_LABEL, FACT_LEVELS, type FactLevel };

export const DISMISS_REASONS = ["Fora do perfil", "Fora da região", "Sem prazo viável", "Informação incorreta",
  "Duplicado", "Já é atendido", "Não indica necessidade", "Outro"] as const;

/** Feiras e encontros: a prospecção começa de 60 a 90 dias antes (ajustável). */
const FAIR_KINDS: Kind[] = ["exhibiting", "fair", "sponsor", "organizer", "convention"];
export const FAIR_LEAD_DEFAULT = 90;
const FAIR_LEAD_END = 60;
/** Tipos em que a data é a ocasião de uso do brinde. */
const OCCASION: Kind[] = [...FAIR_KINDS, "anniversary", "inauguration", "launch", "campaign", "endomarketing",
  "enrollment", "university", "seasonal", "franchise", "expansion"];
/** Contato que partiu do cliente não vence sozinho. */
const NEVER_EXPIRES: Kind[] = ["ad_lead", "inbound", "referral"];
/** Sinal sem data volta para revisão depois deste prazo. */
export const REVALIDATE_DAYS = 90;

export function fairLeadDays(rules: Record<string, unknown> | null | undefined) {
  const v = rules?.fair_lead_days;
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 365 ? v : FAIR_LEAD_DEFAULT;
}

export type Deadlines = {
  /** Início e fim da janela ideal de abordagem (fim nulo quando não há janela). */
  approachFrom: string | null; approachUntil: string | null;
  /** Último dia para fechar e ainda produzir e entregar (ou enviar a proposta). */
  deadlineOn: string | null;
  /** Campos das regras comerciais que usaram o padrão. */
  assumed: string[];
};

export function deadlines(kind: Kind, occursOn: string | null, rules: Record<string, unknown> | null | undefined): Deadlines {
  const { total, assumed } = leadDays(rules);
  const none = { approachFrom: null, approachUntil: null, deadlineOn: null, assumed };
  if (!occursOn) return none;
  // Em compra pública a data é o fim das propostas; o fornecimento segue o edital.
  if (kind === "public_purchase") return { ...none, deadlineOn: occursOn, assumed: [] };
  if (!OCCASION.includes(kind)) return none;
  const deadlineOn = addDays(occursOn, -total);
  if (!FAIR_KINDS.includes(kind)) return { approachFrom: addDays(deadlineOn, -30), approachUntil: deadlineOn, deadlineOn, assumed };
  const lead = fairLeadDays(rules);
  const approachFrom = addDays(occursOn, -lead);
  const end = addDays(occursOn, -Math.min(FAIR_LEAD_END, lead));
  const approachUntil = end < deadlineOn ? end : deadlineOn;
  return { approachFrom: approachFrom < approachUntil ? approachFrom : approachUntil, approachUntil, deadlineOn, assumed };
}

export function expiresOn(kind: Kind, occursOn: string | null) {
  return NEVER_EXPIRES.includes(kind) ? null : occursOn;
}

/** Força da intenção/sinal de compra (0 a 40). Pedido do dono (03/01/2027): não depende de compatibilidade de produto. */
const INTENT: Record<Kind, number> = {
  ad_lead: 40, inbound: 40, repurchase: 32, referral: 32, public_purchase: 28, exhibiting: 28,
  inauguration: 24, anniversary: 24, convention: 24, sponsor: 24, launch: 24,
  campaign: 20, endomarketing: 20, fair: 20, organizer: 20, enrollment: 20, university: 20, franchise: 20,
  expansion: 18, hiring: 12, seasonal: 12, partnership: 12, news: 8, other: 8,
};

/**
 * Potencial de recorrência/geração de negócios (0 a 10). Ocasiões que tendem a se repetir (patrocínio
 * anual, convenção, feira, franquia, campanha) valem mais que eventos de uma vez só (inauguração,
 * lançamento, aniversário de fundação).
 */
const RECURRING_KINDS: Kind[] = ["sponsor", "convention", "fair", "exhibiting", "organizer", "franchise",
  "seasonal", "campaign", "endomarketing", "repurchase", "referral", "ad_lead", "inbound", "public_purchase"];
const recurrence = (kind: Kind) => (RECURRING_KINDS.includes(kind) ? 10 : 4);

export type Strategy = { regions?: string[] | null; priority_zones?: string[] | null };
export function inPriorityRegion(s: { city?: string | null; region?: string | null; zone?: string | null }, strategy?: Strategy | null) {
  const wanted = [...(strategy?.regions ?? []), ...(strategy?.priority_zones ?? [])].map(fold).filter((w) => w.length > 1);
  const have = [s.city, s.region, s.zone].filter(Boolean).map((v) => fold(v!));
  return have.some((h) => wanted.some((w) => h === w || h === `zona ${w}` || `zona ${h}` === w));
}

export type Scored = {
  kind: Kind; occursOn: string | null; factLevel: FactLevel; sourceUrl: string | null;
  score: number | null; confidence: number | null; city?: string | null; region?: string | null; zone?: string | null;
};
/**
 * Fato confirmado (não hipótese/previsão) com link da fonte: sem isso, a pontuação não vira cluster A
 * sozinha. factLevel "confirmed" é sobre a OCASIÃO em si (aconteceu/vai acontecer, fonte confirma),
 * não sobre a empresa ter declarado intenção de comprar brindes. Pedido do dono (03/01/2027): a
 * oportunidade é avaliada independentemente de o agente já saber qual produto oferecer — identificar
 * o produto específico é tarefa da negociação comercial, não critério de classificação. Por isso
 * compatibilidade de produto (score) NUNCA entra aqui nem em priority(): só ocasião confirmada + fonte.
 */
export const CLUSTER_A_CUTOFF = 70;
/**
 * Licitação (public_purchase) é sempre frente pública, separada do comercial privado (pedido do dono,
 * 03/01/2027): sem prazo de propostas confirmado (occursOn, que aqui é o fim das propostas — ver
 * deadlines()), não é oportunidade pronta para abordagem, mesmo com fato confirmado e fonte.
 */
export function hasSufficientEvidence(s: Pick<Scored, "kind" | "occursOn" | "factLevel" | "sourceUrl">) {
  if (s.kind === "public_purchase" && s.occursOn == null) return false;
  return s.factLevel === "confirmed" && s.sourceUrl != null;
}

/**
 * 0 a 100: força da intenção/sinal de compra (40), evidência e confirmação (30), prazo/urgência
 * comercial (20) e potencial de recorrência (10). Pedido do dono (03/01/2027). A compatibilidade com
 * produto específico do catálogo (score) não entra na conta — nem como exigência, nem como bônus ou
 * penalidade: é referência para a abordagem comercial, não para a classificação.
 */
export function priority(s: Scored, today: string, rules?: Record<string, unknown> | null, strategy?: Strategy | null) {
  const d = deadlines(s.kind, s.occursOn, rules);
  let timing = 6;
  if (s.occursOn && s.occursOn < today) timing = 0;
  else if (d.deadlineOn && today > d.deadlineOn) timing = 4;
  else if (d.approachFrom) {
    const wait = daysBetween(today, d.approachFrom);
    timing = wait <= 0 ? 20 : wait <= 30 ? 14 : 8;
  } else if (d.deadlineOn) timing = 20;
  const evidence = { confirmed: 20, hypothesis: 8, forecast: 4 }[s.factLevel] + (s.sourceUrl ? 10 : 0);
  const raw = Math.min(100, INTENT[s.kind] + timing + evidence + recurrence(s.kind) + (inPriorityRegion(s, strategy) ? 5 : 0));
  // Pedido do dono: pontuação numérica alta sozinha não basta para cluster A sem evidência real.
  return raw >= CLUSTER_A_CUTOFF && !hasSufficientEvidence(s) ? CLUSTER_A_CUTOFF - 1 : raw;
}

export type Known = {
  kind: string; company_name: string; company_document: string | null; occurs_on: string | null;
  dedupe_key: string; sourceUrl?: string | null; evidence?: string | null;
  /** Presentes só quando vem do banco (não em literais de teste antigos): permitem consolidar em vez de duplicar. */
  id?: string; status?: string; history?: unknown;
};

/** Mesma checagem de similaridade de ambiguity(), mas devolve o registro batido (para juntar evidências). */
export function findSimilar(c: Candidate & { companyDocument?: string | null }, known: Known[]): Known | null {
  if (c.kind === "public_purchase") return null;
  const document = normalizeDocument(c.companyDocument);
  const name = normalizeName(c.companyName);
  for (const k of known) {
    if (k.kind !== c.kind || k.dedupe_key === dedupeKey(c)) continue;
    const sameDocument = Boolean(document && k.company_document && normalizeDocument(k.company_document) === document);
    const similar = sameDocument || (name !== "" && matchCompany({ company: c.companyName },
      [{ id: "k", name: k.company_name, document: null, domain: null, aliases: [] }]).kind !== "new");
    if (!similar) continue;
    if (c.occursOn && k.occurs_on && Math.abs(daysBetween(c.occursOn, k.occurs_on)) > 7) continue;
    return k;
  }
  return null;
}
/**
 * Mesma identidade e ocasião com chave diferente: não junta nem descarta, pede revisão.
 * Chave igual é o mesmo sinal (tratado pelo índice único).
 */
export function ambiguity(c: Candidate & { companyDocument?: string | null }, known: Known[]): string | null {
  if (c.kind === "public_purchase") return null; // o link do edital identifica
  const key = dedupeKey(c);
  if (known.some((k) => k.dedupe_key === key)) return null;
  const document = normalizeDocument(c.companyDocument);
  const name = normalizeName(c.companyName);
  for (const k of known) {
    if (k.kind !== c.kind) continue;
    const sameDocument = Boolean(document && k.company_document && normalizeDocument(k.company_document) === document);
    const similar = sameDocument || (name !== "" && matchCompany({ company: c.companyName },
      [{ id: "k", name: k.company_name, document: null, domain: null, aliases: [] }]).kind !== "new");
    if (!similar) continue;
    if (c.occursOn && k.occurs_on && Math.abs(daysBetween(c.occursOn, k.occurs_on)) > 7) continue;
    return `Pode repetir um sinal de "${k.company_name}" na mesma ocasião.`;
  }
  return null;
}
