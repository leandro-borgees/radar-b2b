/**
 * Base de conhecimento comercial persistente da Geobrindes, consultada pelo agente de prospecção
 * (via guidance em ai-search.ts) e pelo próprio código (critérios obrigatórios de ABC, exclusão de
 * falsos positivos). Tudo aqui é determinístico e versionado no código — não é aprendido sozinho
 * pela IA a partir de poucas amostras (o dono pediu isso explicitamente): mudar um critério aqui é
 * sempre uma edição de código revisada, nunca um ajuste automático silencioso.
 */
import { classifyFront, type Front, type Kind } from "./signal";

export const IDEAL_CUSTOMER_PROFILE = {
  summary: "Empresas de médio e grande porte no Brasil com evento, ocasião ou necessidade recorrente " +
    "de brindes corporativos, kits de boas-vindas ou embalagens personalizadas: RH (onboarding, " +
    "datas comemorativas), marketing/eventos (feiras, convenções, lançamentos), e operações em " +
    "expansão (novas lojas, franquias, contratação em volume).",
  excludes: "Pessoa física, microempreendedor sem CNPJ ativo, e qualquer empresa cujo próprio negócio " +
    "é fornecer brindes/kits/embalagens personalizadas (é concorrente, não cliente).",
} as const;

export const PRODUCT_CATALOG = [
  { product: "Brindes corporativos personalizados", fitsOccasions: ["inauguration", "anniversary", "fair", "exhibiting", "sponsor"] as Kind[] },
  { product: "Kits de boas-vindas (onboarding)", fitsOccasions: ["hiring", "enrollment", "university"] as Kind[] },
  { product: "Embalagens personalizadas", fitsOccasions: ["launch", "campaign", "seasonal"] as Kind[] },
  { product: "Kits para convenções e eventos internos", fitsOccasions: ["convention", "endomarketing"] as Kind[] },
  { product: "Kits de expansão/franquia (placas, uniformes, brindes de inauguração)", fitsOccasions: ["expansion", "franchise"] as Kind[] },
] as const;

/**
 * Quem é quem nas duas frentes — a mesma palavra ("feira", "patrocínio") pode vir de lados opostos
 * do negócio. classifyFront (signal.ts) já resolve isso a partir do kind; aqui é a explicação textual
 * usada no guidance da IA, para a extração já separar certo em vez de corrigir depois.
 */
export const ENTITY_ROLES = [
  { role: "comprador", description: "Quem precisaria comprar brindes/kits/embalagens para um evento, equipe ou campanha própria — o prospect real." },
  { role: "fornecedor/concorrente", description: "Outra empresa de brindes oferecendo os mesmos produtos (ex. \"somos especialistas em brindes, peça orçamento\") — nunca um prospect, é quem a Geobrindes compete com." },
  { role: "expositor/patrocinador", description: "Empresa confirmada participando ou patrocinando um evento (kind=exhibiting/sponsor) — prospect real, precisa de material para a própria participação." },
  { role: "organizador", description: "Quem organiza a feira/convenção em si — só é prospect se houver evidência de necessidade comercial própria (patrocínio, brinde para participante); senão é só o calendário do evento, não uma empresa." },
  { role: "diretório/calendário genérico", description: "Página-lista de feiras/eventos do ano, sem nenhuma empresa específica por trás — nunca um prospect." },
] as const;

/** kind=fair/organizer sem essas palavras no texto é calendário genérico: mesma lista de prospecting.ts, fonte única. */
export const COMMERCIAL_NEED_WORDS = [
  "patrocin", "brinde", "material promocional", "parceiro comercial", "ativação de marca",
  "chamada para fornecedor", "apoio institucional", "cota de patrocínio", "permuta",
] as const;

export const FALSE_POSITIVE_RULES = [
  "Concorrente (outra empresa de brindes) oferecendo produtos não é demanda — é oferta.",
  "Feira/evento existir, por si só, não é uma empresa com necessidade de compra.",
  "Organizador sem nenhuma palavra de necessidade comercial no texto é só o calendário do evento.",
  "Notícia institucional (prêmio, balanço financeiro, nomeação de executivo) sem ligação a ocasião de compra não é sinal.",
  "Licitação pública com prazo de propostas já vencido não é oportunidade aberta.",
] as const;

/** Critérios obrigatórios: pontuação alta sozinha não garante cluster A — rules.ts:hasSufficientEvidence aplica isso de fato. */
export const MANDATORY_CLUSTER_A_CRITERIA = [
  "Fato confirmado (não hipótese/previsão).",
  "Fonte com link verificável.",
  "Ausência de contato (telefone/WhatsApp/e-mail) NÃO reduz a força — isso é apurado depois de aceitar o sinal.",
] as const;

export type EvalDimension = "intentStrength" | "catalogFit" | "evidenceQuality" | "urgency" | "recurrencePotential";
export const EVAL_WEIGHTS: Record<EvalDimension, number> = {
  intentStrength: 35, catalogFit: 25, evidenceQuality: 20, urgency: 15, recurrencePotential: 5,
};

export type ClassifiedExample = {
  id: string; kind: Kind; front: Front; cluster: "A" | "B" | "C" | "descarte"; ambiguous: boolean;
  text: string; reasoning: string; synthetic: true;
};

const COMPANIES = ["Empresa Sintética Alfa", "Empresa Sintética Beta", "Empresa Sintética Gama", "Empresa Sintética Delta",
  "Empresa Sintética Épsilon", "Empresa Sintética Zeta", "Empresa Sintética Eta"];
const PRODUCTS = ["kits de boas-vindas", "brindes personalizados", "embalagens sob medida", "canecas personalizadas",
  "mochilas corporativas", "agendas personalizadas", "kits de uniforme"];

type Scenario = {
  kind: Kind; cluster: ClassifiedExample["cluster"]; ambiguous?: boolean;
  text: (company: string, product: string) => string; reasoning: string;
};

const SCENARIOS: Scenario[] = [
  { kind: "ad_lead", cluster: "A", text: (c, p) => `"${c}: estamos buscando fornecedor para produzir 500 ${p} para nosso evento em 30 dias."`,
    reasoning: "Demanda explícita, quantidade e prazo definidos — prioridade máxima." },
  { kind: "inbound", cluster: "A", ambiguous: false, text: (c, p) => `"${c} pediu orçamento de ${p} diretamente pelo site."`,
    reasoning: "Contato direto do prospect é a evidência mais forte possível de intenção." },
  { kind: "other", cluster: "B", ambiguous: true, text: (c, p) => `"${c} mencionou que pode precisar de ${p} 'em algum momento do ano'."`,
    reasoning: "Intenção real, mas sem prazo nem quantidade — investigar antes de priorizar." },
  { kind: "exhibiting", cluster: "A", text: (c) => `"${c} confirmou presença como expositora na feira do setor em fevereiro."`,
    reasoning: "Participação confirmada numa ocasião que tipicamente demanda brindes para o estande." },
  { kind: "sponsor", cluster: "B", text: (c) => `"${c} é patrocinadora oficial da convenção do setor."`,
    reasoning: "Patrocínio é sinal antecipado real — a marca patrocinadora, não o evento." },
  { kind: "organizer", cluster: "B", text: (c) => `"${c}, organizadora do evento, abriu chamada de patrocínio com cota de brindes para participantes."`,
    reasoning: "Organizador COM evidência de necessidade comercial própria — não descartar incondicionalmente." },
  { kind: "organizer", cluster: "descarte", text: (c) => `"${c} é a organizadora da feira anual do setor."`,
    reasoning: "Organizador genérico, sem nenhuma palavra de necessidade comercial — é só o calendário do evento." },
  { kind: "fair", cluster: "descarte", text: (c) => `"Confira a ${c}, uma das principais feiras do setor em 2027."`,
    reasoning: "Feira existir não é, por si só, uma empresa com necessidade de compra." },
  { kind: "inauguration", cluster: "B", text: (c) => `"${c} vai inaugurar uma nova unidade no próximo trimestre."`,
    reasoning: "Ocasião futura concreta, mas ainda sem pedido explícito — sinal antecipado." },
  { kind: "expansion", cluster: "C", ambiguous: true, text: (c) => `"${c} pretende abrir dez novas unidades ao longo do ano."`,
    reasoning: "Potencial real, mas genérico e sem data — baixo sinal isolado, acompanhar." },
  { kind: "hiring", cluster: "C", text: (c) => `"${c} abriu processo seletivo para 200 posições."`,
    reasoning: "Contratação em volume pode virar kit de onboarding, mas é fraco sozinho." },
  { kind: "public_purchase", cluster: "B", text: (c, p) => `"${c} (órgão público) publicou edital para aquisição de ${p}, propostas até data futura."`,
    reasoning: "Licitação com prazo ainda aberto — frente própria, não entra no A/B/C comercial privado." },
  { kind: "public_purchase", cluster: "descarte", text: (c, p) => `"Edital de ${c} para ${p} com propostas encerradas há 3 meses."`,
    reasoning: "Prazo de propostas já vencido — não é oportunidade aberta." },
  { kind: "other", cluster: "descarte", text: (c, p) => `"${c}: somos especialistas em ${p}. Solicite seu orçamento!"`,
    reasoning: "Empresa OFERECENDO o próprio produto — concorrente, não comprador." },
  { kind: "news", cluster: "descarte", text: (c) => `"${c} anunciou balanço financeiro recorde no trimestre."`,
    reasoning: "Notícia institucional sem ligação a nenhuma ocasião de compra." },
];

/** Cada cenário x cada empresa sintética, com o produto variando por índice (não combinatório): 15 cenários x 7 empresas = 105 exemplos. */
function buildExamples(): ClassifiedExample[] {
  const examples: ClassifiedExample[] = [];
  let n = 0;
  for (const scenario of SCENARIOS) {
    for (let i = 0; i < COMPANIES.length; i++) {
      n++;
      const company = COMPANIES[i], product = PRODUCTS[i % PRODUCTS.length];
      examples.push({
        id: `synthetic-${n}`, kind: scenario.kind, front: classifyFront(scenario.kind),
        cluster: scenario.cluster, ambiguous: scenario.ambiguous ?? false,
        text: scenario.text(company, product), reasoning: scenario.reasoning, synthetic: true,
      });
    }
  }
  return examples;
}

/** >=100 exemplos classificados (ver teste), todos sintéticos — nunca importados como sinais reais. */
export const CLASSIFIED_EXAMPLES: ClassifiedExample[] = buildExamples();

/** Texto compacto para anexar ao guidance da IA (ai-search.ts) — sem alterar o prompt padrão dos demais chamadores. */
export function buildGuidance(): string {
  const roles = ENTITY_ROLES.map((r) => `- ${r.role}: ${r.description}`).join("\n");
  const falsePositives = FALSE_POSITIVE_RULES.map((r) => `- ${r}`).join("\n");
  const examples = CLASSIFIED_EXAMPLES.slice(0, 8).map((e) => `- [${e.kind}/${e.cluster}] ${e.text} (${e.reasoning})`).join("\n");
  return [
    `Perfil de cliente ideal: ${IDEAL_CUSTOMER_PROFILE.summary}`,
    `Nunca prospect: ${IDEAL_CUSTOMER_PROFILE.excludes}`,
    `Quem é quem:\n${roles}`,
    `Descarte como falso positivo:\n${falsePositives}`,
    `Exemplos classificados (amostra):\n${examples}`,
  ].join("\n\n");
}
