/** Regras puras dos sinais (sem banco), cobertas por tests/signals.test.ts. */
import { z } from "zod";
import type { Origin, Signal as OpportunitySignal } from "@/modules/crm/types";
import { fold, normalizeName } from "@/modules/radar/match";
import { httpUrl, isoDate } from "@/modules/radar/text";

export const KINDS = ["exhibiting", "anniversary", "inauguration", "launch", "campaign", "public_purchase", "ad_lead", "other",
  "fair", "sponsor", "organizer", "expansion", "franchise", "convention", "endomarketing", "enrollment", "university",
  "hiring", "news", "inbound", "repurchase", "referral", "partnership", "seasonal"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABEL: Record<Kind, string> = {
  exhibiting: "Vai expor em feira", anniversary: "Festa ou aniversário", inauguration: "Inauguração", launch: "Lançamento",
  campaign: "Campanha", public_purchase: "Compra pública", ad_lead: "Lead de anúncio", other: "Outro",
  fair: "Feira ou congresso", sponsor: "Patrocinador de evento", organizer: "Organizador de evento", expansion: "Expansão",
  franchise: "Franquia", convention: "Convenção", endomarketing: "Endomarketing", enrollment: "Matrículas",
  university: "Evento universitário", hiring: "Contratação em volume (hipótese de onboarding)", news: "Notícia",
  inbound: "Contato recebido", repurchase: "Recompra", referral: "Indicação", partnership: "Possível parceiro",
  seasonal: "Data sazonal",
};
export const FACT_LEVELS = ["confirmed", "hypothesis", "forecast"] as const;
export type FactLevel = (typeof FACT_LEVELS)[number];
export const FACT_LABEL: Record<FactLevel, string> = { confirmed: "Fato confirmado", hypothesis: "Hipótese", forecast: "Previsão" };

/**
 * "evidence_pending" (pedido do dono, 03/01/2027): achado observado no fluxo assistido (ex.: LinkedIn)
 * cuja URL original não pôde ser capturada ainda — preserva empresa/evidência/ocasião para revisão
 * manual, nunca como lead pronto. Fica fora de OPEN (service.ts), então acceptSignal nunca o aceita
 * automaticamente; só volta ao fluxo normal (needs_review) depois que alguém completa a evidência.
 */
export const STATUSES = ["new", "needs_review", "evidence_pending", "accepted", "dismissed", "expired"] as const;
export type Status = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<Status, string> = { new: "Novos", needs_review: "Revisar",
  evidence_pending: "Evidência pendente", accepted: "Aceitos", dismissed: "Descartados", expired: "Expirados" };

const blank = (v: unknown) => (v == null || (typeof v === "string" && !v.trim()) ? null : v);
const nullable = <T extends z.ZodType>(s: T) => z.preprocess(blank, s.nullable());
const required = (label: string, min: number, max: number) => z.string({ error: `Informe ${label}.` }).trim()
  .min(min, `Informe ${label}.`).max(max, `Texto longo demais em ${label}.`);
/** Valor preenchido e inválido é recusado; não vira vazio em silêncio. */
const converted = (convert: (v: string) => string | null, message: string) => z.string().transform((v, ctx) => {
  const out = convert(v);
  if (!out) { ctx.addIssue({ code: "custom", message }); return z.NEVER; }
  return out;
});

export const candidateSchema = z.object({
  kind: z.enum(KINDS, { error: "Escolha o tipo do sinal." }),
  companyName: required("o nome da empresa", 2, 200),
  description: required("a descrição", 3, 1000),
  occursOn: nullable(converted(isoDate, "Data inválida.")),
  city: nullable(z.string().trim().max(80)),
  sourceName: required("a fonte", 1, 120),
  sourceUrl: nullable(converted((v) => httpUrl(v), "Use um link começando com http ou https.")),
  evidence: nullable(z.string().trim().max(2000, "Evidência longa demais.")),
  score: nullable(z.coerce.number().int("Nota deve ser um número inteiro.").min(0, "Nota de 0 a 100.").max(100, "Nota de 0 a 100.")),
  factLevel: nullable(z.enum(FACT_LEVELS)).optional(),
});
/** Candidato já normalizado, como um conector devolve. */
export type Candidate = z.output<typeof candidateSchema>;

/**
 * Mesmo tipo, empresa e data = mesmo sinal, venha de onde vier.
 * Sem data, o link (ou a descrição) evita juntar fatos diferentes.
 */
export function dedupeKey(c: Pick<Candidate, "kind" | "companyName" | "occursOn" | "sourceUrl" | "description">) {
  const company = normalizeName(c.companyName) || fold(c.companyName);
  // Compra pública: um órgão tem várias com o mesmo prazo, e o prazo pode ser prorrogado. O link identifica.
  const when = c.kind === "public_purchase" && c.sourceUrl ? c.sourceUrl
    : c.occursOn ?? (c.sourceUrl || fold(c.description));
  return `${c.kind}|${company}|${when}`.slice(0, 500);
}

/** Remove repetidos dentro do mesmo lote; fica o primeiro. */
export function dedupe(list: Candidate[]): (Candidate & { key: string })[] {
  const seen = new Map<string, Candidate & { key: string }>();
  for (const c of list) {
    const key = dedupeKey(c);
    if (!seen.has(key)) seen.set(key, { ...c, key });
  }
  return [...seen.values()];
}

/** O CRM só aceita quatro sinais; o tipo real segue no motivo. A plataforma do anúncio não é presumida. */
export function toOpportunity(kind: Kind): { signal: OpportunitySignal; inbound: boolean; channel: Origin["channel"] } {
  if (kind === "public_purchase") return { signal: "public_request", inbound: false, channel: "manual" };
  if (kind === "ad_lead" || kind === "inbound") return { signal: "confirmed_interest", inbound: true, channel: "unknown" };
  return { signal: "observed_participation", inbound: false, channel: kind === "exhibiting" || kind === "fair" ? "event" : "manual" };
}

export const quality = (score: number | null, hasEvidence: boolean) =>
  score === null ? (hasEvidence ? "medium" : "low") : score >= 70 ? "high" : score >= 40 ? "medium" : "low";

export type Front = "explicit" | "signal" | "public_purchase";
/**
 * As duas frentes da prospecção (demanda explícita x sinal antecipado) e licitação pública, a
 * partir do kind já existente — sem campo novo. kind=fair/organizer/sponsor/exhibiting/convention e
 * as ocasiões futuras (inauguração, lançamento, franquia, expansão, aniversário, sazonal, campanha,
 * endomarketing, matrícula, universidade, contratação em volume) são sinal antecipado: a empresa
 * ainda não pediu nada, mas algo futuro sugere necessidade. O resto (contato direto, indicação,
 * recompra, parceria, notícia, lead de anúncio ou outro) é tratado como demanda explícita.
 */
const SIGNAL_KINDS = new Set<Kind>(["fair", "organizer", "sponsor", "exhibiting", "convention", "inauguration",
  "launch", "franchise", "expansion", "anniversary", "seasonal", "campaign", "endomarketing", "enrollment",
  "university", "hiring"]);
export function classifyFront(kind: Kind): Front {
  if (kind === "public_purchase") return "public_purchase";
  return SIGNAL_KINDS.has(kind) ? "signal" : "explicit";
}

export const reason = (s: { kind: Kind; description: string; occurs_on: string | null; source_name: string; source_url: string | null }) =>
  // Data e link vêm antes da descrição para não serem cortados.
  `${KIND_LABEL[s.kind]}${s.occurs_on ? ` em ${s.occurs_on.split("-").reverse().join("/")}` : ""} (${s.source_url ?? s.source_name}): ${s.description}`.slice(0, 500);

/** Tipos em que a data é a ocasião de uso do brinde. Em lead, compra pública e outros ela pode ser outra coisa. */
const OCCASIONS: Kind[] = ["exhibiting", "anniversary", "inauguration", "launch", "campaign",
  "fair", "sponsor", "organizer", "convention", "endomarketing", "enrollment", "university", "seasonal"];
/** Tipos em que a empresa participa de um evento de terceiros (ligam a events/participations); as demais ocasiões são da própria empresa. */
export const EVENT_KINDS: Kind[] = ["exhibiting", "fair", "sponsor", "organizer", "convention", "university"];
/** Data da ocasião que gera prazo de abordagem; passada ou de outro tipo não gera. */
export const occasionDate = (kind: Kind, occursOn: string | null, today: string) =>
  occursOn && occursOn >= today && OCCASIONS.includes(kind) ? occursOn : null;
