/**
 * Enriquecimento preliminar de contato: só PROPÕE canais públicos, nunca cria empresa/contato no CRM.
 * O dono decide se usa ao aceitar o sinal (acceptSignal já cria o registro formal).
 */
import { anthropicWebSearch, type SearchDeps } from "@/modules/intel/web-search";

export type ContactCandidate = { channel: "site" | "email" | "phone"; value: string; verified: false };

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const SITE_RE = /https?:\/\/[^\s),.]+(?:\.[^\s),.]+)*/g;
const PHONE_RE = /\(?\d{2}\)?[\s.-]?\d{4,5}[\s.-]?\d{4}/g;

/** Extração pura, sem rede: nunca inventa canal, só lê o que já está no texto. */
export function parseContactCandidates(text: string): ContactCandidate[] {
  const found: ContactCandidate[] = [];
  const seen = new Set<string>();
  const add = (channel: ContactCandidate["channel"], value: string) => {
    const key = `${channel}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ channel, value, verified: false });
  };
  for (const m of text.match(SITE_RE) ?? []) add("site", m);
  for (const m of text.match(EMAIL_RE) ?? []) add("email", m);
  for (const m of text.match(PHONE_RE) ?? []) add("phone", m.trim());
  return found;
}

export type ContactOutcome = { candidates: ContactCandidate[] } | { error: string };

export async function findContactChannels(deps: SearchDeps,
  company: { name: string; domain?: string | null; city?: string | null }): Promise<ContactOutcome> {
  const provider = anthropicWebSearch(deps);
  if (!provider) return { error: "Provedor de busca não configurado." };
  const outcome = await provider.search({
    system: "Você procura canais de contato comercial PÚBLICOS e verificáveis (site institucional, telefone ou " +
      "e-mail de contato/atendimento) de uma empresa específica. Nunca invente: relate só o que encontrar, com a " +
      "fonte. Se não encontrar nada confiável, diga isso claramente em vez de supor.",
    prompt: `Empresa: ${company.name}${company.domain ? ` (site conhecido: ${company.domain})` : ""}` +
      `${company.city ? `, ${company.city}` : ""}. Encontre um canal de contato comercial oficial.`,
    purpose: "signal_contact_enrichment",
  });
  if ("error" in outcome) return outcome;
  return { candidates: parseContactCandidates(outcome.text) };
}
