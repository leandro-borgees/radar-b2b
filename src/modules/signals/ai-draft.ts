/** O que a IA devolve sobre um fato e como vira um candidato válido. Saída da IA é dado não confiável. */
import { z } from "zod";
import { mask } from "@/modules/ai/mask";
import { approxOccasionDate, isoDate } from "@/modules/radar/text";
import { candidateSchema, FACT_LEVELS, KINDS, type Candidate, type Kind } from "./signal";

/** Lead de anúncio só entra pela integração: aqui viraria interesse confirmado sem ser. */
export const AI_KINDS = KINDS.filter((k): k is Exclude<Kind, "ad_lead"> => k !== "ad_lead");

/** Sem limites de tamanho: o esquema enviado à API não os aceita. O corte é feito em toCandidate. */
export const draftSchema = z.object({
  kind: z.enum(AI_KINDS), companyName: z.string(), description: z.string(),
  occursOn: z.string().nullable(), city: z.string().nullable(), evidence: z.string().nullable(),
  factLevel: z.string().nullable().optional(), score: z.number().nullable().optional(),
});

export const DRAFT_RULES = `Campos: kind (um de: ${AI_KINDS.join(", ")}; exhibiting = vai expor em feira, anniversary = festa ou aniversário, ` +
  "inauguration = inauguração, launch = lançamento, campaign = campanha, public_purchase = compra pública, other = outro), " +
  "companyName (empresa ou organização), description (o fato, em uma ou duas frases), occursOn (AAAA-MM-DD ou null: se só o mês/trimestre " +
  "for conhecido, não invente o dia, deixe null e cite o período no evidence), city (ou null), evidence (trecho curto que comprova, ou null). " +
  `factLevel: "confirmed" quando a OCASIÃO/fato em si é comprovada por uma fonte (mesmo que a empresa não tenha dito que vai comprar brindes), ` +
  '"hypothesis" quando a própria ocasião é incerta ou inferida, "forecast" quando é um plano da empresa ainda não realizado, ou null se não souber. ' +
  "Nunca marque confirmed só porque a empresa mencionou precisar de brindes: isso é hypothesis (o campo é sobre o FATO, não sobre a intenção de compra). " +
  "Não presuma o ano de uma edição futura de evento recorrente quando a fonte não disser: se o ano não estiver claro, deixe occursOn null. " +
  "score: 0 a 100, o quanto os produtos do fornecedor (perfil acima, se houver) combinam com essa oportunidade, ou null se não souber avaliar. " +
  "Não invente: o que não estiver explícito é null. " +
  "Somente dados de empresas e organizações: nunca inclua nome, cargo, e-mail, telefone ou documento de pessoas.";

const clip = (s: string | null, max: number) => (s ? mask(s).trim().slice(0, max) : null);

export function toCandidate(raw: unknown, source: { name: string; url: string | null }): Candidate | null {
  const d = draftSchema.safeParse(raw);
  if (!d.success) return null;
  const exact = isoDate(d.data.occursOn);
  // Sem dia exato, tenta mês/trimestre citado no próprio texto (nunca inventa o dia) — pedido do dono, 03/01/2027.
  const approx = exact ? null : approxOccasionDate(`${d.data.occursOn ?? ""} ${d.data.description} ${d.data.evidence ?? ""}`);
  const evidence = clip(d.data.evidence, 2000);
  const c = candidateSchema.safeParse({
    kind: d.data.kind,
    companyName: d.data.companyName.trim().slice(0, 200),
    description: clip(d.data.description, 1000),
    occursOn: exact ?? approx?.occursOn ?? null,
    city: clip(d.data.city, 80),
    evidence: approx ? [evidence, `(data aproximada: ${approx.label}, dia não divulgado)`].filter(Boolean).join("\n") : evidence,
    sourceName: source.name.slice(0, 120), sourceUrl: source.url,
    score: d.data.score ?? null,
    factLevel: (FACT_LEVELS as readonly string[]).includes(d.data.factLevel ?? "") ? d.data.factLevel : null,
  });
  return c.success ? c.data : null;
}
