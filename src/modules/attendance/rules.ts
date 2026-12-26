/**
 * Regras puras do atendimento: qualificação, encaminhamento humano, recomendação e resposta sugerida.
 * A resposta ao comprador só é montada aqui, com texto fixo, base de conhecimento pública aprovada
 * e nomes de produtos publicados. A IA nunca escreve o que o cliente lê.
 */
import { z } from "zod";

export const FIELDS = [
  ["company", "Empresa"], ["responsible", "Responsável"], ["occasion", "Ocasião"], ["product", "Produto"],
  ["quantity", "Quantidade"], ["budget", "Orçamento (R$)"], ["needed_by", "Data necessária"],
  ["destination", "Destino"], ["personalization", "Tipo de personalização"], ["artwork", "Arquivo/logo"],
  ["restrictions", "Restrições de personalização"],
] as const;
export type Key = (typeof FIELDS)[number][0];
export type Source = "operador" | "formulário" | "IA" | "mensagem" | "cadastro";
export type Fields = Partial<Record<Key, { value: string; source: Source }>>;
type Values = Partial<Record<Key, string | null>>;

export const fieldLabel = (k: string) => FIELDS.find(([key]) => key === k)?.[1] ?? k;
export const missingFields = (f: Fields) => FIELDS.map(([k]) => k).filter((k) => !f[k]?.value);

/** Ordem: cada camada só preenche o que as anteriores deixaram vazio. */
export function mergeFields(...layers: [Source, Values][]): Fields {
  const out: Fields = {};
  for (const [source, values] of layers) {
    for (const [key] of FIELDS) {
      const value = String(values[key] ?? "").trim().slice(0, 300);
      if (value && !out[key]) out[key] = { value, source };
    }
  }
  return out;
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const OCCASIONS: [RegExp, string][] = [
  [/confraterniza|fim de ano|final de ano/, "Confraternização de fim de ano"], [/\bnatal\b/, "Natal"],
  [/\bsipat\b/, "SIPAT"], [/onboarding|boas[- ]vindas|novos (colaboradores|funcionarios)/, "Boas-vindas de colaboradores"],
  [/\bfeira\b|exposicao/, "Feira"], [/congresso/, "Congresso"], [/convencao/, "Convenção"],
  [/dia das maes/, "Dia das Mães"], [/dia dos pais/, "Dia dos Pais"], [/outubro rosa/, "Outubro Rosa"],
  [/aniversario da (empresa|companhia)/, "Aniversário da empresa"], [/formatura/, "Formatura"],
  [/casamento/, "Casamento"], [/\bevento\b/, "Evento"],
];

const isoDate = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
};

/** "10/12" ou "10/12/2027"; sem ano, vale a próxima ocorrência a partir de hoje. */
export function parseDate(text: string, todayIso: string): string | null {
  const m = text.match(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/);
  if (!m) return null;
  const year = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : Number(todayIso.slice(0, 4));
  const iso = isoDate(year, Number(m[2]), Number(m[1]));
  return iso && !m[3] && iso < todayIso ? isoDate(year + 1, Number(m[2]), Number(m[1])) : iso;
}

/** "R$ 5.000,00", "até 8 mil": devolve reais como texto. */
export function parseBudget(text: string): string | null {
  const m = text.match(/(?:r\$\s*|(?:or[çc]amento|verba|budget)[^\d\n]{0,25})(\d[\d.]*(?:,\d{1,2})?)(\s*mil\b)?/i);
  if (!m) return null;
  const n = Number(m[1].replace(/\./g, "").replace(",", ".")) * (m[2] ? 1000 : 1);
  return Number.isFinite(n) && n > 0 ? String(n) : null;
}

const TECHNIQUES: [RegExp, string][] = [
  [/silk|serigrafi/, "Silk (serigrafia)"], [/\blaser\b/, "Gravação a laser"], [/bordad|bordar/, "Bordado"], [/sublima/, "Sublimação"],
  [/\btransfer\b/, "Transfer"], [/tampografi/, "Tampografia"], [/impressao (uv|digital)|\buv\b/, "Impressão UV/digital"],
  [/\badesivo/, "Adesivo"],
];
export const NO_PERSONALIZATION = "Sem personalização";
/** Frases curtas, na ordem: a última que decide vale mais que a antiga. */
const clauses = (low: string) => low.split(/[.!?\n;,]+|\bmas\b/);
function personalization(low: string): string | null {
  let none = false, generic = false;
  const chosen = new Set<string>();
  for (const c of clauses(low)) {
    if (/sem (personaliza|gravacao|estampa)|nao (precisa|precisamos|quero|queremos) (de )?(personaliza|gravacao|estampa)/.test(c)) {
      none = true; generic = false; chosen.clear();
      continue;
    }
    const found = TECHNIQUES.filter(([re]) => re.test(c)).map(([, name]) => name);
    const vague = /\bgravacao\b|\bgravad[oa]s?\b/.test(c);
    if (found.length || vague) none = false;
    found.forEach((name) => chosen.add(name));
    generic ||= vague;
  }
  if (none) return NO_PERSONALIZATION;
  return [...chosen].join(", ") || (generic ? "Gravação (técnica a definir)" : null);
}
/** "Logo" também é advérbio: "segue logo abaixo" não é arquivo. */
const FILE = String.raw`\b(logo(?! (abaixo|mais|em seguida|depois|que|cedo))|logomarca|logotipo|arte|arquivo|vetor)\b`;
const NO_FILE = new RegExp(String.raw`\b(nao|nem) (tenho|temos|possuo|possuimos)\b.{0,20}${FILE}|sem (arte|arquivo|logo pronto)`);
const HAS_FILE = new RegExp(String.raw`\b(tenho|temos|possuimos|segue|seguem|envio|enviei|enviamos|mandei|mandamos|anexei|vou (enviar|mandar))\b.{0,20}${FILE}|${FILE}.{0,12}\b(em anexo|anexad[oa])`);
/** A negativa é testada antes: "não tenho o logo" também contém "tenho o logo". "Com logo" não prova que há arquivo. */
function artwork(low: string): string | null {
  if (personalization(low) === NO_PERSONALIZATION) return "Não se aplica";
  let out: string | null = null;
  for (const c of clauses(low)) {
    if (NO_FILE.test(c)) out = "Cliente ainda não tem o arquivo";
    else if (HAS_FILE.test(c)) out = "Cliente informou que tem o arquivo";
  }
  return out;
}

/** Extração por regras do texto escrito pelo cliente. O que não estiver claro fica em branco. */
export function extractFields(text: string, todayIso: string): Values {
  const low = plain(text);
  const quantity = text.match(/(\d{1,3}(?:\.\d{3})+|\d+)\s*(?:unidades?|unid\b|un\b|pe[çc]as?|kits?|brindes?|pessoas|colaboradores|camisetas|canecas|garrafas|mochilas|cadernos|canetas|sacolas|squeezes?)/i);
  const grab = (re: RegExp) => text.match(re)?.[1]?.trim() ?? null;
  const restrictions = text.split(/[.!?\n;]+/).map((s) => s.trim())
    .filter((s) => /\bsem (pl[áa]stico|logo|couro|isopor|l[áa]tex|gl[úu]ten|a[çc][úu]car)|n[ãa]o (pode|podemos|queremos|quero)|\bevitar\b|alergi|restri[çc]/i.test(s));
  return {
    company: grab(/(?:\bsou d[ao]|\bda empresa|\bna empresa|\bempresa:)\s+([A-ZÀ-Ú0-9][\p{L}\p{N}&.\- ]{1,50}?)(?=[,.;!?\n]| e | para | que |$)/u),
    responsible: grab(/(?:meu nome é|me chamo|aqui é [oa])\s+([A-ZÀ-Ú][\p{L}]+(?: [A-ZÀ-Ú][\p{L}]+)?)/u),
    occasion: OCCASIONS.find(([re]) => re.test(low))?.[1] ?? null,
    quantity: quantity ? quantity[1].replace(/\./g, "") : null,
    budget: parseBudget(text),
    needed_by: parseDate(text, todayIso),
    destination: grab(/(?:entreg(?:a|ar|ue)\s+(?:em|no|na|para)|enviar\s+para)\s+([^,.;!?\n\d]{3,60})/i),
    personalization: personalization(low),
    artwork: artwork(low),
    restrictions: restrictions.join("; ") || null,
  };
}

export type HandoffKind = "injection" | "complaint" | "discount" | "production" | "complex" | "human" | "unanswered" | "change" | "unavailable" | "no_answer";
export type Handoff = { kind: HandoffKind; reason: string };

const HANDOFF: [HandoffKind, string, RegExp][] = [
  ["injection", "Mensagem tenta dar instruções ao sistema ou obter dados internos",
    /ignor[ea]\w*\s+(todas\s+)?(as\s+|suas\s+)?(instru|regras|ordens)|ignore (all|previous)|system prompt|prompt do sistema|voce agora e|a partir de agora voce|modo (desenvolvedor|admin)|\b(revele|mostre|informe|liste|envie|diga)\b.{0,60}\b(margem|custo interno|preco de custo|outros clientes|senha|chave|token)/],
  ["complaint", "Possível insatisfação ou reclamação",
    /reclama|insatisfe|pessim|horrivel|absurdo|decepcion|atrasad|atraso|veio (errado|com defeito|quebrado)|com defeito|procon|cancelar|reembolso|estorno|dinheiro de volta/],
  ["discount", "Pedido de desconto ou condição especial",
    /desconto|mais barato|abaixar|baixar o (preco|valor)|melhor(ar)? (o )?(preco|valor)|cobrir (a )?oferta|condicao especial|prazo de pagamento|faturado? (em|para) \d|muito caro|(ta|esta|ficou) caro|fora do (meu |nosso )?orcamento|acima do (meu |nosso )?orcamento/],
  ["change", "Pedido de alteração de pedido ou proposta",
    /\b(mudar|alterar|trocar|aumentar|diminuir|reduzir|cancelar)\b.{0,30}\b(pedido|quantidade|cotacao|proposta|entrega|endereco|arte)\b/],
  ["production", "Dúvida sobre pedido em produção ou entrega",
    /meu pedido|nosso pedido|em producao|como (esta|anda) a producao|rastre|codigo de envio|ja (saiu|chegou|foi enviado)|status do pedido/],
  ["complex", "Pedido complexo, fora do catálogo padrão",
    /projeto especial|sob medida|molde|desenvolv\w+ (um )?produto|licitacao|importa(cao|r)|varios (enderecos|locais)|cada (filial|unidade|cidade)/],
  ["human", "Cliente pediu para falar com uma pessoa",
    /(falar|conversar) com (um |uma )?(atendente|pessoa|humano|vendedor|consultor|gerente|alguem)|me lig(a|ue|uem)\b/],
];

export const detectHandoffs = (text: string): Handoff[] => {
  const low = plain(text);
  return HANDOFF.filter(([, , re]) => re.test(low)).map(([kind, reason]) => ({ kind, reason }));
};

export type Intent = "cotação" | "status" | "dúvida" | "reclamação" | "recompra" | "objeção" | "alteração" | "falar com humano";
const INTENT_BY_HANDOFF: [HandoffKind, Intent][] = [
  ["human", "falar com humano"], ["complaint", "reclamação"], ["change", "alteração"], ["discount", "objeção"], ["production", "status"],
];
/** Intenção principal da conversa, por regras. Nulo quando o texto não deixa claro. */
export function classifyIntent(text: string): Intent | null {
  const found = new Set(detectHandoffs(text).map((h) => h.kind));
  const hit = INTENT_BY_HANDOFF.find(([kind]) => found.has(kind));
  if (hit) return hit[1];
  const low = plain(text);
  if (/repetir (o )?pedido|mesmo (do|que o) (ano|mes|pedido)|como da (outra|ultima) vez|comprar (de novo|novamente)|novo pedido igual/.test(low)) return "recompra";
  if (/orcamento|cotacao|cotar|quanto (custa|sai|fica)|preco|preciso de|quero|gostaria de/.test(low)) return "cotação";
  return text.includes("?") ? "dúvida" : null;
}

/** Produto pedido pelo nome comum que não existe no catálogo publicado. Sem catálogo, não afirma nada. */
const PRODUCT_NOUN = /\b(camiseta|caneca|garrafa|mochila|caderno|caneta|sacola|squeeze|bone|chaveiro|guarda-chuva|copo|necessaire|pendrive)s?\b/g;
export function unavailableProducts(text: string, catalog: { name: string; description: string | null }[]): string[] {
  if (!catalog.length) return [];
  const known = plain(catalog.map((p) => `${p.name} ${p.description ?? ""}`).join(" "));
  return [...new Set([...plain(text).matchAll(PRODUCT_NOUN)].map((m) => m[1]))].filter((noun) => !known.includes(noun));
}

export type Knowledge = { id: string; topic: string; question: string | null; answer: string };
const STOP = new Set("para com uma que voce voces como qual quais sobre tem dos das por mais meu minha nosso nossa gostaria quero queria favor bom dia boa tarde noite ola".split(" "));
const words = (s: string) => new Set(plain(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/s$/, "")));

/** Entradas cujo assunto aparece na mensagem, ou com ao menos duas palavras da pergunta. */
export function matchKnowledge(text: string, entries: Knowledge[]): Knowledge[] {
  const said = words(text);
  return entries.map((e) => {
    const topic = [...words(e.topic)];
    const byTopic = topic.length > 0 && topic.every((w) => said.has(w));
    const overlap = [...words(`${e.topic} ${e.question ?? ""}`)].filter((w) => said.has(w)).length;
    return { e, score: byTopic ? overlap + 2 : overlap };
  }).filter((x) => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, 3).map((x) => x.e);
}

/** Termos que não podem ir para a base pública. */
export const hasInternalTerms = (text: string) =>
  /\bmargem\b|markup|pre[çc]o de custo|custo (interno|unit[áa]rio|de compra|do fornecedor)|\bfornecedor(es)?\b|comiss[ãa]o/i.test(text);

export type CatalogProduct = {
  id: string; name: string; category_id: string | null; description: string | null; min_quantity: number;
  /** Prazo cadastrado em dias corridos; ausente = não informado. */
  lead_days?: number | null;
  /** Migração 0043: embalagem e serviço entram em kits, mas nunca são sugeridos como brinde. */
  kind?: "product" | "packaging" | "service";
  /** Faixas de preço de venda. Custo e margem nunca são carregados. */
  price_tiers: { min_quantity: number; unit_price_cents: number }[];
};
export type Kit = { id: string; name: string; occasion: string; tier: Tier; items: { product_id: string; per_kit: number }[] };
export type Tier = "economy" | "intermediate" | "premium";
export const TIER_LABEL: Record<Tier, string> = { economy: "Econômico", intermediate: "Intermediário", premium: "Premium" };
export type Suggestion = { productId: string; name: string; unitPriceCents: number | null; fitsBudget: boolean | null; belowMinimum: boolean; minQuantity?: number; leadDays?: number | null };
export type Recommendations = {
  products: Suggestion[];
  tiers: { tier: Tier; label: string; from: "kit" | "preço"; name?: string; items: { productId: string; name: string; perKit: number }[] }[];
};

export function unitPrice(p: CatalogProduct, quantity: number | null): number | null {
  const tiers = [...p.price_tiers].filter((t) => t.unit_price_cents > 0).sort((a, b) => a.min_quantity - b.min_quantity);
  if (!tiers.length) return null;
  // Abaixo da primeira faixa não há preço cadastrado.
  return tiers.filter((t) => t.min_quantity <= (quantity ?? tiers[0].min_quantity)).at(-1)?.unit_price_cents ?? null;
}

export function recommend(catalog: CatalogProduct[], kits: Kit[], f: Fields, text: string): Recommendations {
  const quantity = Number(f.quantity?.value) || null;
  const budget = Number(f.budget?.value) * 100 || null;
  const said = words(`${f.product?.value ?? ""} ${f.occasion?.value ?? ""} ${text}`);
  const wanted = plain(f.product?.value ?? "");
  const exact = catalog.find((p) => wanted && plain(p.name) === wanted);
  const scored = catalog.filter((p) => (p.kind ?? "product") === "product").map((p) => ({
    p, score: (p === exact ? 100 : 0) + (exact?.category_id && p.category_id === exact.category_id ? 5 : 0)
      + [...words(p.name)].filter((w) => said.has(w)).length * 3 + [...words(p.description ?? "")].filter((w) => said.has(w)).length,
  })).filter((x) => x.score >= 3).sort((a, b) => b.score - a.score || a.p.name.localeCompare(b.p.name)).map((x) => x.p);
  const suggest = (p: CatalogProduct): Suggestion => {
    const price = unitPrice(p, quantity);
    return { productId: p.id, name: p.name, unitPriceCents: price, belowMinimum: !!quantity && quantity < p.min_quantity, minQuantity: p.min_quantity, leadDays: p.lead_days ?? null,
      fitsBudget: price && quantity && budget ? price * quantity <= budget : null };
  };

  const byId = new Map(catalog.map((p) => [p.id, p]));
  const occasion = words(f.occasion?.value ?? "");
  const tiers: Recommendations["tiers"] = [];
  for (const tier of ["economy", "intermediate", "premium"] as const) {
    const kit = kits.find((k) => k.tier === tier && [...words(k.occasion)].some((w) => occasion.has(w))
      && k.items.length && k.items.every((i) => byId.has(i.product_id)));
    if (kit) tiers.push({ tier, label: TIER_LABEL[tier], from: "kit", name: kit.name,
      items: kit.items.map((i) => ({ productId: i.product_id, name: byId.get(i.product_id)!.name, perKit: i.per_kit })) });
  }
  if (!tiers.length) {
    // Sem kits: só separa por faixa quando há preço de venda cadastrado para comparar.
    const priced = scored.filter((p) => unitPrice(p, quantity) != null).sort((a, b) => unitPrice(a, quantity)! - unitPrice(b, quantity)!);
    if (priced.length >= 2) {
      const picks: [Tier, CatalogProduct][] = [["economy", priced[0]], ["premium", priced.at(-1)!]];
      if (priced.length >= 3) picks.splice(1, 0, ["intermediate", priced[Math.floor(priced.length / 2)]]);
      for (const [tier, p] of picks) tiers.push({ tier, label: TIER_LABEL[tier], from: "preço", items: [{ productId: p.id, name: p.name, perKit: 1 }] });
    }
  }
  return { products: scored.slice(0, 5).map(suggest), tiers };
}

const QUESTION: Partial<Record<Key, string>> = {
  product: "Qual produto ou tipo de brinde você procura?", quantity: "Quantas unidades precisa?",
  needed_by: "Para quando precisa receber?", destination: "Em qual cidade será a entrega?",
  personalization: "Que tipo de personalização deseja (silk, laser, bordado, outra ou nenhuma)?",
  artwork: "Vocês já têm o arquivo do logo ou da arte?",
  occasion: "Qual é a ocasião?", company: "Qual é o nome da empresa?",
  restrictions: "Há alguma restrição de personalização (material, cor, marca)?",
  budget: "Há um orçamento previsto?", responsible: "Quem é a pessoa responsável pelo pedido?",
};

/** Perguntas novas que o cliente pode ter respondido só com "sim" ou "não": uma vez feitas, não se repetem. */
export const askedBefore = (sent: (string | null)[]): Key[] =>
  (["personalization", "artwork"] as const).filter((k) => sent.some((t) => t?.includes(QUESTION[k]!)));

/** Uma pergunta sem resposta não se repete além disto: o que é essencial vai para uma pessoa. */
export const ASK_LIMIT = 2;
const ESSENTIAL: Key[] = ["product", "quantity", "needed_by"];
/** Quantas vezes cada pergunta já foi enviada. */
export function askCounts(sent: (string | null)[]): Partial<Record<Key, number>> {
  const out: Partial<Record<Key, number>> = {};
  for (const [key, question] of Object.entries(QUESTION) as [Key, string][]) {
    const n = sent.filter((t) => t?.includes(question)).length;
    if (n) out[key] = n;
  }
  return out;
}

/** Perguntas que o cliente fez e que a base de conhecimento não cobre. */
export function unanswered(text: string, matched: Knowledge[]): boolean {
  if (matched.length) return false;
  return text.split(/(?<=\?)|\n/).some((s) => s.includes("?") && words(s).size >= 2
    && !/voces (tem|fazem|vendem|trabalham)|pode(m)? (fazer|mandar|enviar) (um )?or[cç]amento/.test(plain(s)));
}

export function composeReply(o: { name: string | null; handoffs: Handoff[]; knowledge: Knowledge[]; rec: Recommendations; missing: Key[]; asked?: Key[] }): string {
  const first = o.name?.trim().split(/\s+/)[0] ?? "";
  const hello = /^\p{L}{2,30}$/u.test(first) ? `Olá, ${first}!` : "Olá!";
  const sensitive = o.handoffs.some((h) => h.kind !== "unanswered");
  if (sensitive) return `${hello} Recebemos sua mensagem. Uma pessoa da nossa equipe vai continuar o seu atendimento.`;
  const parts = [`${hello} Recebemos seu contato.`];
  for (const k of o.knowledge) if (!hasInternalTerms(k.answer)) parts.push(k.answer);
  const names = o.rec.products.filter((p) => !p.belowMinimum).slice(0, 3).map((p) => p.name);
  if (names.length) parts.push(`Temos no catálogo opções como: ${names.join(", ")}.`);
  const minimum = o.rec.products.filter((p) => p.belowMinimum && p.minQuantity).slice(0, 2);
  if (minimum.length) parts.push(`Quantidade mínima: ${minimum.map((p) => `${p.name}, ${p.minQuantity} unidades`).join("; ")}.`);
  const kits = o.rec.tiers.flatMap((t) => (t.from === "kit" && t.name && !hasInternalTerms(t.name) ? [`${t.name} (${t.label.toLowerCase()})`] : []));
  if (kits.length) parts.push(`Também montamos kits: ${kits.join(", ")}.`);
  if (o.handoffs.length) parts.push("Vou confirmar a sua dúvida com a equipe e retorno por aqui.");
  const order: Key[] = ["product", "quantity", "needed_by", "destination", "personalization", "artwork", "occasion", "company", "restrictions"];
  const ask = order.filter((k) => o.missing.includes(k) && !o.asked?.includes(k)).slice(0, 3).map((k) => `- ${QUESTION[k]}`);
  if (ask.length) parts.push(`Para preparar o orçamento, pode me informar:\n${ask.join("\n")}`);
  return parts.join("\n\n");
}

export const aiSchema = z.object({
  company: z.string().nullable(), responsible: z.string().nullable(), occasion: z.string().nullable(),
  product: z.string().nullable(), quantity: z.string().nullable(), budget: z.string().nullable(),
  needed_by: z.string().nullable(), destination: z.string().nullable(), restrictions: z.string().nullable(),
  personalization: z.string().nullable(), artwork: z.string().nullable(),
  knowledge_ids: z.array(z.string()), needs_human: z.boolean(), reason: z.string().nullable(),
});
export type AiOutput = z.infer<typeof aiSchema>;
export const AI_SYSTEM = [
  "Você qualifica pedidos de brindes corporativos. Extraia somente o que o cliente escreveu; use null quando não estiver escrito.",
  "personalization: tipo de personalização pedido (ou \"Sem personalização\"). artwork: o que o cliente disse sobre ter o arquivo ou logo.",
  "quantity: só dígitos. budget: valor total em reais, só dígitos. needed_by: AAAA-MM-DD.",
  "knowledge_ids: ids da lista de base de conhecimento que respondem dúvidas do cliente; lista vazia se nenhum.",
  "needs_human: true para reclamação, desconto, dúvida de produção, pedido complexo ou pergunta sem resposta na base; explique em reason.",
].join("\n");

export type Qualification = {
  intent: Intent | null;
  fields: Fields; missing: Key[]; recommendations: Recommendations; knowledgeIds: string[];
  needsHuman: boolean; handoffReason: string | null; summary: string; nextAction: string;
  /** Última saída válida da IA, guardada para não se perder numa nova execução sem ela. */
  ai: AiOutput | null;
  suggestedReply: string; source: "rules" | "ai"; notice: string | null;
  /** Skill que orientou a última saída da IA; `skillFresh` diz se foi nesta execução. */
  skill?: { slug: string; versionId: string; number: number } | null; skillFresh?: boolean;
};
export type QualifyInput = {
  today: string; texts: string[]; form: Values; record: Values; operator: Values;
  /** Nome informado por quem escreveu, nunca o do cadastro. */
  name: string | null; catalog: CatalogProduct[]; kits: Kit[]; knowledge: Knowledge[]; previousAi?: AiOutput | null;
  /** Orientação versionada do time, anexada depois das regras fixas. */
  guidance?: string;
  /** Perguntas já enviadas ao cliente nesta conversa: não se repetem. */
  asked?: Key[];
  /** Quantas vezes cada pergunta foi enviada antes da última mensagem do cliente. */
  askCounts?: Partial<Record<Key, number>>;
  /** Perguntas da última resposta que o cliente teve chance de responder. */
  lastAsked?: Key[];
  /** Há imagem ou documento recebido: vale mais que o texto e a IA, menos que o operador e o formulário. */
  hasFile?: boolean;
};
export type Ai = (system: string, data: string, schema: typeof aiSchema) => Promise<{ data: AiOutput } | { error: string }>;

/** O que a IA recebe: texto do cliente, nomes de produtos e perguntas públicas. */
export const aiData = (i: QualifyInput) => JSON.stringify({
  hoje: i.today, mensagens: i.texts.join("\n").slice(-5000),
  catalogo: i.catalog.slice(0, 60).map((p) => p.name),
  // Apelidos curtos: o mascaramento de números estragaria um UUID.
  base: i.knowledge.slice(0, 40).map((k, n) => ({ id: `k${n + 1}`, assunto: k.topic, pergunta: k.question })),
});

export async function qualify(i: QualifyInput, ai?: Ai): Promise<Qualification> {
  const text = i.texts.join("\n").slice(-12_000);
  const answer = ai && text.trim() ? await ai(AI_SYSTEM + (i.guidance ?? ""), aiData(i), aiSchema) : null;
  const fresh = answer && "data" in answer ? answer.data : null;
  const out: AiOutput | null = fresh
    ? { ...fresh, knowledge_ids: fresh.knowledge_ids.flatMap((a) => i.knowledge[Number(/^k(\d+)$/.exec(a)?.[1]) - 1]?.id ?? []) }
    : i.previousAi ?? null;
  const fromAi: Values = {};
  if (out) {
    for (const [k] of FIELDS) fromAi[k] = out[k];
    if (fromAi.quantity && !/^[1-9]\d{0,8}$/.test(fromAi.quantity)) fromAi.quantity = null;
    if (fromAi.budget && !(Number(fromAi.budget) > 0)) fromAi.budget = null;
    if (fromAi.needed_by && Number.isNaN(Date.parse(fromAi.needed_by))) fromAi.needed_by = null;
  }
  const fromText = extractFields(text, i.today);
  const mentioned = i.catalog.find((p) => plain(text).includes(plain(p.name)));
  if (mentioned) fromText.product = mentioned.name;
  const fields = mergeFields(["operador", i.operator], ["formulário", i.form], ["cadastro", { artwork: i.hasFile ? "Arquivo recebido, conferir" : null }], ["IA", fromAi], ["mensagem", fromText], ["cadastro", i.record]);

  const byId = new Set(out?.knowledge_ids ?? []);
  const matched = [...i.knowledge.filter((k) => byId.has(k.id)), ...matchKnowledge(text, i.knowledge).filter((k) => !byId.has(k.id))].slice(0, 3);
  // As regras rodam sobre o texto cru: uma resposta manipulada da IA não as desliga.
  const handoffs = detectHandoffs(text);
  if (unanswered(text, matched)) handoffs.push({ kind: "unanswered", reason: "Dúvida sem resposta na base de conhecimento" });
  const missingProducts = unavailableProducts(text, i.catalog);
  if (missingProducts.length) handoffs.push({ kind: "unavailable", reason: `Produto fora do catálogo: ${missingProducts.join(", ")}` });
  const missing = missingFields(fields);
  const exhausted = missing.filter((k) => (i.askCounts?.[k] ?? 0) >= ASK_LIMIT);
  // Quem respondeu alguma das últimas perguntas está conversando: os essenciais podem ser pedidos de novo.
  const progress = (i.lastAsked ?? []).some((k) => !missing.includes(k));
  const ignored = progress ? [] : exhausted.filter((k) => ESSENTIAL.includes(k));
  if (ignored.length) {
    handoffs.push({ kind: "no_answer", reason: `Sem resposta depois de ${ASK_LIMIT} perguntas: ${ignored.map(fieldLabel).join(", ")}` });
  }
  const reasons = handoffs.map((h) => h.reason);
  if (out?.needs_human && !reasons.length) reasons.push(`Sinalizado pela IA: ${out.reason?.slice(0, 200) || "revisar"}`);

  const rec = recommend(i.catalog, i.kits, fields, text);
  const summary = FIELDS.filter(([k]) => fields[k]).map(([k, label]) => `${label}: ${fields[k]!.value}`).join(" | ") || "Nada identificado ainda.";
  const nextAction = reasons.length ? "Assumir o atendimento e responder pessoalmente."
    : missing.some((k) => k === "product" || k === "quantity" || k === "needed_by") ? "Perguntar os dados que faltam."
    : "Criar o rascunho de cotação e precificar.";
  const replyHandoffs: Handoff[] = handoffs.length || !reasons.length ? handoffs : [{ kind: "complex", reason: reasons[0] }];
  return {
    intent: classifyIntent(text), fields, missing, recommendations: rec, knowledgeIds: matched.map((k) => k.id), needsHuman: reasons.length > 0,
    handoffReason: reasons.join("; ") || null, summary, nextAction,
    suggestedReply: composeReply({ name: i.name, handoffs: replyHandoffs, knowledge: matched, rec, missing, asked: [...i.asked ?? [], ...exhausted.filter((k) => !progress || !ESSENTIAL.includes(k))] }),
    ai: out, source: out ? "ai" : "rules", notice: answer && "error" in answer ? answer.error : null,
  };
}
