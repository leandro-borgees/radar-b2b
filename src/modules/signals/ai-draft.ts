/** O que a IA devolve sobre um fato e como vira um candidato válido. Saída da IA é dado não confiável. */
import { z } from "zod";
import { mask } from "@/modules/ai/mask";
import { isoDate } from "@/modules/radar/text";
import { candidateSchema, KINDS, type Candidate, type Kind } from "./signal";

/** Lead de anúncio só entra pela integração: aqui viraria interesse confirmado sem ser. */
export const AI_KINDS = KINDS.filter((k): k is Exclude<Kind, "ad_lead"> => k !== "ad_lead");

/** Sem limites de tamanho: o esquema enviado à API não os aceita. O corte é feito em toCandidate. */
export const draftSchema = z.object({
  kind: z.enum(AI_KINDS), companyName: z.string(), description: z.string(),
  occursOn: z.string().nullable(), city: z.string().nullable(), evidence: z.string().nullable(),
});

export const DRAFT_RULES = `Campos: kind (um de: ${AI_KINDS.join(", ")}; exhibiting = vai expor em feira, anniversary = festa ou aniversário, ` +
  "inauguration = inauguração, launch = lançamento, campaign = campanha, public_purchase = compra pública, other = outro), " +
  "companyName (empresa ou organização), description (o fato, em uma ou duas frases), occursOn (AAAA-MM-DD ou null), " +
  "city (ou null), evidence (trecho curto que comprova, ou null). Não invente: o que não estiver explícito é null. " +
  "Somente dados de empresas e organizações: nunca inclua nome, cargo, e-mail, telefone ou documento de pessoas.";

const clip = (s: string | null, max: number) => (s ? mask(s).trim().slice(0, max) : null);

export function toCandidate(raw: unknown, source: { name: string; url: string | null }): Candidate | null {
  const d = draftSchema.safeParse(raw);
  if (!d.success) return null;
  const c = candidateSchema.safeParse({
    kind: d.data.kind,
    companyName: d.data.companyName.trim().slice(0, 200),
    description: clip(d.data.description, 1000),
    occursOn: isoDate(d.data.occursOn),
    city: clip(d.data.city, 80),
    evidence: clip(d.data.evidence, 2000),
    sourceName: source.name.slice(0, 120), sourceUrl: source.url, score: null,
  });
  return c.success ? c.data : null;
}
