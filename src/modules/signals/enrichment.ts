/**
 * Enriquecimento preliminar de contato: só PROPÕE canais públicos, nunca cria empresa/contato no CRM.
 * O dono decide se usa ao aceitar o sinal (acceptSignal já cria o registro formal).
 */
import { anthropicWebSearch, type SearchDeps } from "@/modules/intel/web-search";
import { CONTACT_KIND_LABEL, type ContactKind } from "./commercial-knowledge";
import type { Kind } from "./signal";

export type ContactCandidate = { channel: "site" | "email" | "phone"; value: string; verified: false; sourceUrl?: string | null };

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const SITE_RE = /https?:\/\/[^\s),.]+(?:\.[^\s),.]+)*/g;
const PHONE_RE = /\(?\d{2}\)?[\s.-]?\d{4,5}[\s.-]?\d{4}/g;

/**
 * Telefone BR válido (pedido do dono, 01/01/2027): DDD (2) + número fixo (8) ou celular (9), sem o
 * código do país ou com ele (55) removido antes de contar. Qualquer outra contagem de dígitos é
 * lixo de extração (ex.: "55 113154421", achado real na homologação) — nunca apresentado como canal.
 */
export function isValidBrPhone(value: string): boolean {
  let digits = value.replace(/\D/g, "");
  if (digits.length >= 12 && digits.startsWith("55")) digits = digits.slice(2);
  if (digits.length === 10) return true; // fixo: DDD (2) + número (8)
  // celular: DDD (2) + 9 dígitos, e o nono dígito (desde a unificação) sempre começa com 9 — sem
  // isso, "55 113154421" (achado real na homologação) passaria por válido só pela contagem.
  if (digits.length === 11) return digits[2] === "9";
  return false;
}

/**
 * Assessoria/agência de imprensa (pedido do dono, 01/01/2027): nunca é quem compra brindes, mesmo
 * sendo um canal oficial e verificável — achado real na homologação (fsb.com.br, golin.com).
 */
const PRESS_KEYWORDS = /imprensa|assessoria.?de.?imprensa|\bpress\b|\bmedia\b/i;
const PRESS_AGENCY_DOMAINS = ["fsb.com.br", "golin.com", "edelman.com", "webershandwick.com", "ogilvy.com",
  "bcw-global.com", "apcomunicacao.com.br", "rpmacomunicacao.com.br", "grupocdn.com.br"];
export function isPressContact(value: string): boolean {
  if (PRESS_KEYWORDS.test(value)) return true;
  const domain = value.split("@")[1]?.toLowerCase();
  return domain != null && PRESS_AGENCY_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/** Endereço/telefone genérico de recepção (info@, contato@, central@, sac@...): nunca prova que chega ao departamento certo. */
const GENERIC_LOCAL_PART = /^(info|contato|contact|central|sac|atendimento|faleconosco|comercial|vendas)@/i;

/** Extração pura, sem rede: nunca inventa canal, só lê o que já está no texto; telefone inválido nunca vira candidato. */
export function parseContactCandidates(text: string, sourceUrl: string | null = null): ContactCandidate[] {
  const found: ContactCandidate[] = [];
  const seen = new Set<string>();
  const add = (channel: ContactCandidate["channel"], value: string) => {
    const key = `${channel}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ channel, value, verified: false, sourceUrl });
  };
  for (const m of text.match(SITE_RE) ?? []) add("site", m);
  for (const m of text.match(EMAIL_RE) ?? []) add("email", m);
  for (const m of text.match(PHONE_RE) ?? []) { const v = m.trim(); if (isValidBrPhone(v)) add("phone", v); }
  return found;
}

/**
 * Corrige o `kind` de um candidato já extraído, sem nenhuma chamada de IA (pedido do dono,
 * 01/01/2027): assessoria de imprensa nunca é relevante para compras, e um endereço/telefone
 * genérico de recepção não prova que chega ao departamento específico que a consulta mirava — por
 * mais que a consulta tenha pedido um departamento, a resposta pode ter devolvido só a recepção.
 */
export function correctContactKind<T extends { channel: ContactCandidate["channel"]; value: string; kind: ContactKind }>(c: T): T {
  if (c.channel === "email" && isPressContact(c.value)) return { ...c, kind: "press" };
  // "department" só se sustenta com um marcador explícito no e-mail (ex.: marketing@, eventos@);
  // um telefone isolado, ou um e-mail de recepção genérico, nunca prova que chega ao setor certo.
  if (c.kind === "department" && (c.channel === "phone" || GENERIC_LOCAL_PART.test(c.value))) return { ...c, kind: "institutional" };
  return c;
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
 * Descoberta de contato melhorada (pedido do dono, 01/01/2027): tenta primeiro extrair do que JÁ
 * está salvo (evidência/descrição), sem nenhuma chamada de IA; só pesquisa na web se não achar nada
 * ali. Quando pesquisa, mira o departamento mais provável pela ocasião (marketing, eventos, compras,
 * RH, canal de fornecedor, WhatsApp comercial) antes de cair num contato institucional genérico —
 * e tenta primeiro no nível econômico (Haiku), só escalando para o padrão (Sonnet) quando o
 * resultado do econômico vier vazio/ambíguo. A troca de modelo é só deste fluxo: não muda o padrão
 * usado pelo resto do Radar B2B.
 */
const DEPARTMENT_BY_KIND: Partial<Record<Kind, { kind: ContactKind; term: string }>> = {
  public_purchase: { kind: "department", term: "departamento de compras/licitações" },
  sponsor: { kind: "department", term: "departamento de marketing ou patrocínios" },
  campaign: { kind: "department", term: "departamento de marketing" },
  endomarketing: { kind: "department", term: "departamento de RH ou endomarketing" },
  hiring: { kind: "department", term: "departamento de RH" },
  enrollment: { kind: "department", term: "departamento de RH ou integração" },
  convention: { kind: "department", term: "departamento de eventos ou marketing" },
  exhibiting: { kind: "department", term: "departamento de eventos ou marketing" },
  fair: { kind: "department", term: "departamento de eventos ou marketing" },
  organizer: { kind: "department", term: "departamento de eventos" },
  inauguration: { kind: "department", term: "departamento de compras ou suprimentos" },
  expansion: { kind: "department", term: "departamento de compras ou suprimentos" },
  franchise: { kind: "department", term: "departamento de expansão ou marketing" },
  ad_lead: { kind: "direct_buyer", term: "responsável direto pela compra" },
  inbound: { kind: "direct_buyer", term: "responsável direto pela compra" },
};

/** Ordem de tentativa: departamento específico (se a ocasião sugerir um) → canal de fornecedor → WhatsApp → institucional (sempre o último recurso). */
export function targetedContactQueries(company: { name: string; domain?: string | null; city?: string | null },
  kind: Kind): { kind: ContactKind; system: string; prompt: string }[] {
  const base = `${company.name}${company.domain ? ` (site conhecido: ${company.domain})` : ""}${company.city ? `, ${company.city}` : ""}`;
  const system = "Você procura canais de contato comercial PÚBLICOS e verificáveis de uma empresa específica. " +
    "Nunca invente: relate só o que encontrar, com a fonte. Se não encontrar nada confiável, diga isso claramente em vez de supor.";
  const queries: { kind: ContactKind; system: string; prompt: string }[] = [];
  const dept = DEPARTMENT_BY_KIND[kind];
  if (dept) queries.push({ kind: dept.kind, system, prompt: `Empresa: ${base}. Encontre o contato (e-mail ou telefone) do ${dept.term} dessa empresa.` });
  queries.push({ kind: "supplier_channel", system, prompt: `Empresa: ${base}. Encontre o canal oficial para fornecedores/parceiros comerciais se existir (ex.: "fale conosco" voltado a fornecedores).` });
  queries.push({ kind: "business_whatsapp", system, prompt: `Empresa: ${base}. Encontre um WhatsApp comercial/empresarial oficial, se divulgado.` });
  queries.push({ kind: "institutional", system, prompt: `Empresa: ${base}. Encontre um canal de contato comercial oficial (telefone ou e-mail institucional).` });
  return queries;
}

export type TypedContactCandidate = ContactCandidate & { kind: ContactKind };
export type DiscoveryOutcome = { candidates: TypedContactCandidate[]; source: "stored" | "economy" | "standard" } | { error: string };

/**
 * `economy` e `standard` são dois SearchDeps do MESMO workspace, só com o nível de modelo diferente
 * (ver intel/research-deps.ts: tier "economy" = Haiku, "standard" = Sonnet) — nunca dois workspaces.
 * `storedText` é evidência/descrição já salva: checado antes de qualquer chamada paga.
 */
export async function discoverContacts(
  deps: { economy: SearchDeps; standard: SearchDeps },
  company: { name: string; domain?: string | null; city?: string | null; kind: Kind; storedText: string },
): Promise<DiscoveryOutcome> {
  const stored = parseContactCandidates(company.storedText);
  if (stored.length) return { candidates: stored.map((c) => correctContactKind({ ...c, kind: "institutional" as const })), source: "stored" };

  const queries = targetedContactQueries(company, company.kind);
  const economy = anthropicWebSearch(deps.economy);
  if (!economy) return { error: "Provedor de busca não configurado." };
  const primary = queries[0];
  const first = await economy.search({ system: primary.system, prompt: primary.prompt, purpose: "signal_contact_enrichment" });
  if ("error" in first) return first;
  const firstUrl = first.trace.hits[0]?.url ?? null;
  const fromEconomy = parseContactCandidates(first.text, firstUrl).map((c) => correctContactKind({ ...c, kind: primary.kind }));
  if (fromEconomy.length) return { candidates: fromEconomy, source: "economy" };

  // Econômico veio vazio/ambíguo: escala uma única vez para o padrão, com a pergunta mais genérica (institucional).
  const standard = anthropicWebSearch(deps.standard);
  if (!standard) return { candidates: [], source: "economy" };
  const fallback = queries[queries.length - 1];
  const second = await standard.search({ system: fallback.system, prompt: fallback.prompt, purpose: "signal_contact_enrichment" });
  if ("error" in second) return second;
  const secondUrl = second.trace.hits[0]?.url ?? null;
  return { candidates: parseContactCandidates(second.text, secondUrl).map((c) => correctContactKind({ ...c, kind: fallback.kind })), source: "standard" };
}

export { CONTACT_KIND_LABEL };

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
