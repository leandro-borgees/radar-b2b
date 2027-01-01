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

/**
 * Investigação complementar (pedido do dono, 03/01/2027): antes de tratar um sinal promissor como B
 * definitivo, confirma com uma busca extra os seis pontos abaixo. Não muda status nem cluster sozinha
 * — só traz o texto da IA para o dono ler antes de decidir (como o enriquecimento de contato).
 */
export type ConfirmationOutcome =
  | { summary: string; occasionConfirmed?: boolean; occursOn?: string | null; sourceUrl?: string | null }
  | { error: string };

const CONFIRMATION_POINTS = ["participação da empresa no evento/ocasião citado", "data da ocasião",
  "identidade da empresa (é mesmo quem o nome sugere, não outra com nome parecido)",
  "papel comercial nessa ocasião (expositora, patrocinadora, organizadora etc.)",
  "possível necessidade de brindes/kits/embalagens nessa ocasião", "canal comercial público para abordagem"];

/** Linha final estruturada (além do texto corrido) para permitir reclassificação automática sem reinterpretar texto livre. */
const STRUCTURED_LINE = /CONFIRMACAO:\s*(\{[\s\S]*\})\s*$/;

export async function confirmOccasion(deps: SearchDeps,
  signal: { companyName: string; kind: string; description: string; occursOn: string | null; city: string | null }): Promise<ConfirmationOutcome> {
  const provider = anthropicWebSearch(deps);
  if (!provider) return { error: "Provedor de busca não configurado." };
  const outcome = await provider.search({
    system: "Você confirma, com fontes públicas reais, um sinal comercial antes de ele virar uma oportunidade. " +
      `Responda em texto corrido, cobrindo cada um destes pontos (diga "não confirmado" quando não achar fonte, nunca invente): ` +
      `${CONFIRMATION_POINTS.join("; ")}. Priorize o site oficial da empresa e do organizador do evento sobre notícia de terceiro. ` +
      'Termine SEMPRE com uma linha exatamente assim (sem nada depois): CONFIRMACAO: {"occasionConfirmed": true ou false, ' +
      '"occursOn": "AAAA-MM-DD" ou null se não achar data exata, "sourceUrl": a url da fonte oficial usada, ou null}. ' +
      "occasionConfirmed só é true com fonte real da própria ocasião (não da intenção de compra).",
    prompt: `Sinal a confirmar — empresa: ${signal.companyName}; tipo: ${signal.kind}; fato: ${signal.description}` +
      `${signal.occursOn ? `; data: ${signal.occursOn}` : ""}${signal.city ? `; local: ${signal.city}` : ""}.`,
    purpose: "signal_occasion_confirmation",
  });
  if ("error" in outcome) return outcome;
  const match = outcome.text.match(STRUCTURED_LINE);
  const summary = (match ? outcome.text.slice(0, match.index) : outcome.text).trim().slice(0, 4000);
  if (!match) return { summary };
  try {
    const parsed = JSON.parse(match[1]) as { occasionConfirmed?: unknown; occursOn?: unknown; sourceUrl?: unknown };
    return { summary, occasionConfirmed: parsed.occasionConfirmed === true,
      occursOn: typeof parsed.occursOn === "string" ? parsed.occursOn : null,
      sourceUrl: typeof parsed.sourceUrl === "string" ? parsed.sourceUrl : null };
  } catch {
    return { summary };
  }
}
