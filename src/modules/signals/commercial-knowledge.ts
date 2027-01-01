/**
 * Base de conhecimento comercial persistente da Geobrindes, consultada pelo agente de prospecção
 * (via guidance em ai-search.ts) e pelo próprio código (critérios obrigatórios de ABC, exclusão de
 * falsos positivos). Tudo aqui é determinístico e versionado no código — não é aprendido sozinho
 * pela IA a partir de poucas amostras (o dono pediu isso explicitamente): mudar um critério aqui é
 * sempre uma edição de código revisada, nunca um ajuste automático silencioso.
 */
import { addDays } from "@/modules/radar/deadline";
import { priority, type FactLevel } from "@/modules/intel/rules";
import { classifyFront, type Front, type Kind } from "./signal";

export const IDEAL_CUSTOMER_PROFILE = {
  summary: "Empresas de médio e grande porte no Brasil com evento, ocasião ou necessidade recorrente " +
    "de brindes corporativos, kits de boas-vindas ou embalagens personalizadas: RH (onboarding, " +
    "datas comemorativas), marketing/eventos (feiras, convenções, lançamentos), e operações em " +
    "expansão (novas lojas, franquias, contratação em volume).",
  excludes: "Pessoa física, microempreendedor sem CNPJ ativo, e qualquer empresa cujo próprio negócio " +
    "é fornecer brindes/kits/embalagens personalizadas (é concorrente, não cliente).",
} as const;

/**
 * Referência do portfólio real da Ageu Brindes (ageubrindes.com.br, conferido em 03/01/2027: copos e
 * canecas, squeezes, mochilas/bolsas térmicas/necessaires, canetas/cadernos, fones/caixas de som,
 * brindes ecológicos, kit churrasco, chaveiros, camisetas/estamparia, entre outros). Usado só para
 * SUGERIR produto na abordagem comercial (suggestProducts) — nunca como filtro de quem pode ser
 * prospectado, nem como requisito ou componente da pontuação ABC (priority() em intel/rules.ts não lê
 * isto). Pedido do dono (03/01/2027): não inventar preço, estoque, capacidade de produção ou prazo.
 */
export const PRODUCT_CATALOG = [
  "Brindes promocionais e institucionais", "Kits corporativos e executivos",
  "Copos, canecas, garrafas e squeezes", "Mochilas, bolsas térmicas e nécessaires",
  "Canetas, cadernos e materiais de escritório", "Fones de ouvido, caixas de som e acessórios tecnológicos",
  "Brindes ecológicos", "Ferramentas e acessórios automotivos", "Chaveiros e acessórios", "Guarda-chuvas",
  "Kits de churrasco e utensílios", "Produtos de cuidados pessoais", "Camisetas, estamparia e personalização",
  "Embalagens e kits personalizados",
] as const;

/**
 * Sugestão de produto por ocasião (inteligência de abordagem comercial, item 4 do pedido do dono de
 * 03/01/2027): são possibilidades, não condição para aceitar o lead — suggestProducts nunca é chamada
 * por priority()/hasSufficientEvidence. O produto definitivo é decidido na negociação comercial.
 */
const APPROACH_BY_KIND: Partial<Record<Kind, readonly string[]>> = {
  convention: ["Kits executivos", "Mochilas", "Garrafas/squeezes", "Cadernos personalizados"],
  fair: ["Materiais promocionais", "Sacolas personalizadas", "Canetas", "Brindes tecnológicos"],
  exhibiting: ["Materiais promocionais", "Sacolas personalizadas", "Canetas", "Brindes tecnológicos"],
  sponsor: ["Materiais de ativação de marca", "Brindes institucionais", "Kits para equipe no estande"],
  organizer: ["Brindes institucionais", "Materiais de ativação de marca"],
  inauguration: ["Brindes para visitantes", "Kits para funcionários", "Materiais institucionais"],
  expansion: ["Brindes para visitantes", "Kits de uniforme", "Materiais institucionais"],
  franchise: ["Kits de inauguração/franquia (placas, uniformes, brindes)", "Materiais institucionais"],
  anniversary: ["Brindes institucionais", "Presentes para clientes VIP"],
  endomarketing: ["Brindes institucionais", "Presentes para clientes VIP", "Camisetas/estamparia"],
  campaign: ["Embalagens personalizadas", "Produtos ecológicos e reutilizáveis", "Sacolas personalizadas"],
  seasonal: ["Embalagens personalizadas", "Brindes sazonais"],
  launch: ["Embalagens personalizadas", "Kits de lançamento"],
  hiring: ["Kits de boas-vindas (onboarding)", "Mochilas", "Cadernos personalizados"],
  enrollment: ["Kits de boas-vindas", "Cadernos e materiais de escritório"],
  university: ["Kits de boas-vindas", "Cadernos e materiais de escritório", "Mochilas"],
  ad_lead: ["Conforme o produto pedido pelo prospect — ver evidência"],
  inbound: ["Conforme o produto pedido pelo prospect — ver evidência"],
  public_purchase: ["Conforme objeto do edital — ver evidência"],
};
/** Fallback para kinds sem mapeamento específico (ex. news/other/partnership/repurchase/referral). */
const GENERIC_SUGGESTIONS = ["Brindes promocionais e institucionais", "Kits corporativos"] as const;
export function suggestProducts(kind: Kind): readonly string[] {
  return APPROACH_BY_KIND[kind] ?? GENERIC_SUGGESTIONS;
}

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

/** kind=fair/organizer sem essas palavras no texto é calendário genérico. Fonte única: prospecting.ts importa daqui. */
export const COMMERCIAL_NEED_WORDS = [
  "patrocin", "brinde", "material promocional", "parceiro comercial", "ativação de marca",
  "chamada para fornecedor", "apoio institucional", "cota de patrocínio", "permuta",
] as const;
export const hasCommercialEvidence = (text: string) =>
  COMMERCIAL_NEED_WORDS.some((w) => text.toLowerCase().includes(w));

/** Sites de concorrentes (outras empresas de brindes) vistos na homologação real. Fonte única: prospecting.ts importa daqui. */
export const COMPETITOR_DOMAINS = new Set([
  "luminatibrindes.com.br", "cotebrindes.com.br", "iniciativabrindes.com.br",
  "overbrindes.com.br", "brindice.com.br", "brindessp.com.br", "giftcampaign.pt",
]);
export const isCompetitorSite = (url: string | null) => {
  try {
    return url != null && COMPETITOR_DOMAINS.has(new URL(url).hostname.replace(/^www\./, ""));
  } catch {
    return false;
  }
};

export const FALSE_POSITIVE_RULES = [
  "Concorrente (outra empresa de brindes) oferecendo produtos não é demanda — é oferta.",
  "Feira/evento existir, por si só, não é uma empresa com necessidade de compra.",
  "Organizador sem nenhuma palavra de necessidade comercial no texto é só o calendário do evento.",
  "Notícia institucional (prêmio, balanço financeiro, nomeação de executivo) sem ligação a ocasião de compra não é sinal.",
  "Licitação pública com prazo de propostas já vencido não é oportunidade aberta.",
  'Consulta de "demanda explícita" (procuro fornecedor, cotação de brindes) não significa que TODO resultado encontrado seja, de ' +
    "fato, um pedido explícito de orçamento: só conta se a evidência for a própria empresa fazendo esse pedido literal; notícia " +
    "genérica que apenas cita a palavra 'brindes' é descarte, mesmo vinda dessa consulta.",
  "Consulta com operador site:<domínio> (ex. site:linkedin.com/posts) deve pesquisar só nesse domínio: sem resultado real dele, " +
    "devolva items vazio — nunca troque em silêncio por outro site como se fosse o mesmo achado; resultado de outro domínio entra " +
    "só se vier de uma busca complementar separada, nunca relatado como se fosse do domínio pedido.",
] as const;

/** Critérios obrigatórios: pontuação alta sozinha não garante cluster A — rules.ts:hasSufficientEvidence aplica isso de fato. */
export const MANDATORY_CLUSTER_A_CRITERIA = [
  "Fato confirmado (não hipótese/previsão).",
  "Fonte com link verificável.",
  "Ausência de contato (telefone/WhatsApp/e-mail) NÃO reduz a força — isso é apurado depois de aceitar o sinal.",
] as const;

/**
 * Distribuição pedida pelo dono (03/01/2027): força da intenção (40), evidência (30), urgência/prazo
 * (20) e recorrência (10) — é a MESMA distribuição de priority() em intel/rules.ts. catalogFit foi
 * removido de propósito: compatibilidade de produto não é critério de classificação.
 */
export type EvalDimension = "intentStrength" | "evidenceQuality" | "urgency" | "recurrencePotential";
export const EVAL_WEIGHTS: Record<EvalDimension, number> = {
  intentStrength: 40, evidenceQuality: 30, urgency: 20, recurrencePotential: 10,
};

/**
 * Qualificação de contatos comerciais (item 5, pedido do dono 03/01/2027): diferencia o tipo de canal
 * achado, nunca confundindo canal de vendas da empresa (para os CLIENTES dela) com seu departamento de
 * compras (onde a Geobrindes venderia). Prioridade: quanto mais útil para a prospecção, mais alto.
 */
export const CONTACT_KINDS = [
  { kind: "direct_buyer", label: "Contato direto do responsável pela compra", priority: 1 },
  { kind: "department", label: "Departamento de marketing, RH, eventos ou compras", priority: 2 },
  { kind: "supplier_channel", label: "Canal destinado a fornecedores", priority: 3 },
  { kind: "business_whatsapp", label: "WhatsApp empresarial", priority: 4 },
  { kind: "institutional", label: "Telefone ou e-mail institucional", priority: 5 },
  // Assessoria/agência de imprensa (pedido do dono, 01/01/2027): achado real na homologação — nunca
  // quem compra brindes, mesmo sendo um canal oficial e verificável da empresa.
  { kind: "press", label: "Assessoria de imprensa (não é quem compra)", priority: 6 },
  { kind: "sales_channel", label: "Canal de vendas da empresa para os próprios clientes dela (não é quem compra brindes)", priority: 7 },
  { kind: "stale", label: "Contato antigo ou não verificado", priority: 8 },
  { kind: "none", label: "Contato não encontrado", priority: 9 },
] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number]["kind"];
export const CONTACT_KIND_LABEL: Record<ContactKind, string> =
  Object.fromEntries(CONTACT_KINDS.map((c) => [c.kind, c.label])) as Record<ContactKind, string>;
/** Ordena por utilidade para a prospecção (menor = mais prioritário), nunca pela ordem em que foi achado. */
export function rankContacts<T extends { kind: ContactKind }>(contacts: T[]): T[] {
  const order = new Map(CONTACT_KINDS.map((c) => [c.kind, c.priority]));
  return [...contacts].sort((a, b) => (order.get(a.kind) ?? 99) - (order.get(b.kind) ?? 99));
}

export type ClassifiedExample = {
  id: string; kind: Kind; front: Front; cluster: "A" | "B" | "C" | "descarte"; ambiguous: boolean;
  factLevel: FactLevel; hasSourceUrl: boolean; sourceUrl?: string; occursInDays: number | null;
  text: string; reasoning: string; synthetic: true;
};

const COMPANIES = ["Empresa Sintética Alfa", "Empresa Sintética Beta", "Empresa Sintética Gama", "Empresa Sintética Delta",
  "Empresa Sintética Épsilon", "Empresa Sintética Zeta", "Empresa Sintética Eta"];
const PRODUCTS = ["kits de boas-vindas", "brindes personalizados", "embalagens sob medida", "canecas personalizadas",
  "mochilas corporativas", "agendas personalizadas", "kits de uniforme"];

export type Scenario = {
  kind: Kind; cluster: ClassifiedExample["cluster"]; ambiguous?: boolean;
  factLevel: FactLevel; hasSourceUrl: boolean; sourceUrl?: string; occursInDays: number | null;
  text: (company: string, product: string) => string; reasoning: string;
};

const SCENARIOS: Scenario[] = [
  { kind: "ad_lead", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: null,
    text: (c, p) => `"${c}: estamos buscando fornecedor para produzir 500 ${p} para nosso evento em 30 dias."`,
    reasoning: "Demanda explícita, quantidade e prazo definidos — prioridade máxima." },
  { kind: "inbound", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: null, ambiguous: false,
    text: (c, p) => `"${c} pediu orçamento de ${p} diretamente pelo site."`,
    reasoning: "Contato direto do prospect é a evidência mais forte possível de intenção." },
  { kind: "other", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null, ambiguous: true,
    text: (c, p) => `"${c} mencionou que pode precisar de ${p} 'em algum momento do ano'."`,
    reasoning: "Intenção real, mas sem prazo, sem fonte e sem quantidade — fraco sozinho, investigar antes de priorizar." },
  { kind: "exhibiting", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: 40,
    text: (c) => `"${c} confirmou presença como expositora na feira do setor em fevereiro."`,
    reasoning: "Participação confirmada, com fonte, numa ocasião que tipicamente demanda brindes para o estande." },
  { kind: "sponsor", cluster: "B", factLevel: "hypothesis", hasSourceUrl: true, occursInDays: 45,
    text: (c) => `"${c} foi mencionada como possível patrocinadora da convenção do setor."`,
    reasoning: "Patrocínio ainda não confirmado oficialmente — sinal antecipado real, mas não fato confirmado." },
  { kind: "organizer", cluster: "B", factLevel: "hypothesis", hasSourceUrl: true, occursInDays: 45,
    text: (c) => `"${c}, organizadora do evento, abriu chamada de patrocínio com cota de brindes para participantes."`,
    reasoning: "Organizador COM evidência de necessidade comercial própria — não descartar incondicionalmente." },
  { kind: "organizer", cluster: "descarte", factLevel: "hypothesis", hasSourceUrl: true, occursInDays: 45,
    text: (c) => `"${c} é a organizadora da feira anual do setor."`,
    reasoning: "Organizador genérico, sem nenhuma palavra de necessidade comercial — é só o calendário do evento." },
  { kind: "fair", cluster: "descarte", factLevel: "confirmed", hasSourceUrl: true, occursInDays: 30,
    text: (c) => `"Confira a ${c}, uma das principais feiras do setor em 2027."`,
    reasoning: "Feira existir não é, por si só, uma empresa com necessidade de compra." },
  { kind: "inauguration", cluster: "B", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: 80,
    text: (c) => `"${c} vai inaugurar uma nova unidade no próximo trimestre."`,
    reasoning: "Ocasião futura concreta, mas ainda sem pedido explícito nem fonte — sinal antecipado." },
  { kind: "expansion", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null, ambiguous: true,
    text: (c) => `"${c} pretende abrir dez novas unidades ao longo do ano."`,
    reasoning: "Potencial real, mas genérico e sem data — baixo sinal isolado, acompanhar." },
  { kind: "hiring", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: (c) => `"${c} abriu processo seletivo para 200 posições."`,
    reasoning: "Contratação em volume pode virar kit de onboarding, mas é fraco sozinho." },
  { kind: "public_purchase", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: 60,
    text: (c, p) => `"${c} (órgão público) publicou edital para aquisição de ${p}, propostas até data futura."`,
    reasoning: "Licitação confirmada, com fonte (PNCP) e prazo aberto — mas é frente própria, nunca entra no A/B/C comercial privado." },
  { kind: "public_purchase", cluster: "descarte", factLevel: "confirmed", hasSourceUrl: true, occursInDays: -90,
    text: (c, p) => `"Edital de ${c} para ${p} com propostas encerradas há 3 meses."`,
    reasoning: "Prazo de propostas já vencido — não é oportunidade aberta." },
  { kind: "other", cluster: "descarte", factLevel: "confirmed", hasSourceUrl: true,
    sourceUrl: "https://cotebrindes.com.br/pagina", occursInDays: null,
    text: (c, p) => `"${c}: somos especialistas em ${p}. Solicite seu orçamento!"`,
    reasoning: "Empresa OFERECENDO o próprio produto, em site de concorrente conhecido — nunca comprador." },
  { kind: "news", cluster: "descarte", factLevel: "confirmed", hasSourceUrl: true, occursInDays: null,
    text: (c) => `"${c} anunciou balanço financeiro recorde no trimestre."`,
    reasoning: "Notícia institucional sem ligação a nenhuma ocasião de compra." },
];

const TODAY_FOR_EVAL = "2027-01-05";

/**
 * O MESMO mecanismo do pipeline real: detectDirectoryNoise/detectCompetitorNoise (prospecting.ts)
 * e priority()/hasSufficientEvidence (intel/rules.ts) — não uma régua separada só para o teste.
 * Usado para avaliar os exemplos sintéticos e provar que a base de conhecimento influencia a
 * classificação de fato, não só o texto do prompt da IA.
 */
export function classifySignal(s: Pick<Scenario, "kind" | "factLevel" | "hasSourceUrl" | "sourceUrl" | "occursInDays"> & { text?: string },
  today = TODAY_FOR_EVAL): { cluster: ClassifiedExample["cluster"]; reason: string } {
  const occursOn = s.occursInDays == null ? null : addDays(today, s.occursInDays);
  if (s.kind === "fair") return { cluster: "descarte", reason: "feira é sempre só o evento, nunca a empresa" };
  if (s.kind === "organizer" && !hasCommercialEvidence(s.text ?? "")) return { cluster: "descarte", reason: "organizador sem evidência de necessidade comercial" };
  if (s.kind === "news") return { cluster: "descarte", reason: "notícia institucional sem ligação a ocasião de compra" };
  if (s.kind === "public_purchase" && occursOn != null && occursOn < today) return { cluster: "descarte", reason: "prazo de propostas já vencido" };
  if (classifyFront(s.kind) === "explicit" && isCompetitorSite(s.sourceUrl ?? null)) return { cluster: "descarte", reason: "site de concorrente, não de comprador" };
  const p = priority({ kind: s.kind, occursOn, factLevel: s.factLevel, sourceUrl: s.hasSourceUrl ? (s.sourceUrl ?? "https://exemplo.invalid/fonte") : null, score: null, confidence: null }, today);
  return { cluster: p >= 70 ? "A" : p >= 40 ? "B" : "C", reason: `priority=${p}` };
}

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
        factLevel: scenario.factLevel, hasSourceUrl: scenario.hasSourceUrl, sourceUrl: scenario.sourceUrl, occursInDays: scenario.occursInDays,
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
  // Amostra por cluster (A/B/C/descarte), não os 8 primeiros do array: sem isso a amostra batia
  // quase só em "ad_lead" (cluster A) e nunca mostrava um exemplo real de descarte/organizador/etc.
  const byCluster = new Map<ClassifiedExample["cluster"], ClassifiedExample[]>();
  for (const e of CLASSIFIED_EXAMPLES) byCluster.set(e.cluster, [...(byCluster.get(e.cluster) ?? []), e]);
  const perCluster = Math.max(1, Math.floor(8 / byCluster.size));
  const sample = [...byCluster.values()].flatMap((list) => list.slice(0, perCluster)).slice(0, 8);
  const examples = sample.map((e) => `- [${e.kind}/${e.cluster}] ${e.text} (${e.reasoning})`).join("\n");
  return [
    `Perfil de cliente ideal: ${IDEAL_CUSTOMER_PROFILE.summary}`,
    `Nunca prospect: ${IDEAL_CUSTOMER_PROFILE.excludes}`,
    `Quem é quem:\n${roles}`,
    `Descarte como falso positivo:\n${falsePositives}`,
    `Exemplos classificados (amostra):\n${examples}`,
  ].join("\n\n");
}
