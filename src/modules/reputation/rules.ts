/** Regras puras do feedback. Categoria, sentimento e urgência são inferências por palavras-chave, nunca fatos. */
import { hasCommitment } from "@/modules/ai/mask";

export const SOURCES = {
  own_survey: "Pesquisa pós-venda própria", google_business: "Perfil da Empresa no Google (conta própria)",
  social_own: "Rede social própria", whatsapp: "WhatsApp autorizado", email: "E-mail recebido", phone: "Ligação",
  site: "Site próprio", in_person: "Presencial",
} as const;
export type Source = keyof typeof SOURCES;
export const CATEGORIES = {
  delay: "Atraso ou prazo", quality: "Qualidade do produto", service: "Atendimento", price: "Preço",
  proposal: "Proposta ou orçamento", praise: "Elogio", other: "Outros",
} as const;
export type Category = keyof typeof CATEGORIES;
export const SENTIMENT = { positive: "Positivo", neutral: "Neutro", negative: "Negativo", mixed: "Misto" } as const;
export const URGENCY = { high: "Alta", medium: "Média", low: "Baixa" } as const;
export const CONFIDENCE = { high: "alta", medium: "média", low: "baixa" } as const;
export const STATUS = { new: "Novo", in_progress: "Em tratamento", resolved: "Resolvido", removed: "Removido" } as const;
/** Prazo interno de resolução, em horas corridas, pela urgência. */
export const SLA_HOURS = { high: 24, medium: 72, low: 168 } as const;

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const WORDS: [Category, RegExp][] = [
  ["delay", /\b(atras\w+|demor\w+|fora do prazo|nao chegou|nao entreg\w+)/],
  ["quality", /\b(defeit\w+|quebrad\w+|qualidade|manchad\w+|riscad\w+|falhad\w+|gravacao|amassad\w+)/],
  ["service", /\b(atendimento|atendente|vendedor\w*|resposta|respond\w+|retorno|educad\w+)/],
  ["price", /\b(preco|caro|barato|cobranca|cobrad\w+)/],
  ["proposal", /\b(proposta|orcamento|cotacao)/],
];
const NEGATIVE = /\b(ruim|pessim\w+|horrivel|insatisf\w+|decepcion\w+|problema\w*|reclam\w+|defeit\w+|quebrad\w+|atras\w+|errad\w+|nunca mais|absurdo|descaso|nao chegou|nao entreg\w+|nao gostei|nao recomendo)/g;
const POSITIVE = /(?<!\bnao )\b(otim\w+|excelente\w*|ador\w+|amei|perfeit\w+|parabens|satisfeit\w+|recomendo|gostei|lind\w+|bom|boa|caprich\w+)/g;
const SEVERE = /\b(procon|processo judicial|advogado|reembolso|estorno|cancelar|golpe|urgente|evento e (hoje|amanha)|machuc\w+)/;

export type Classification = {
  category: Category; sentiment: keyof typeof SENTIMENT; urgency: keyof typeof URGENCY; confidence: keyof typeof CONFIDENCE;
};
export function classifyFeedback(text: string, rating: number | null): Classification {
  const t = norm(text);
  const neg = t.match(NEGATIVE)?.length ?? 0, pos = t.match(POSITIVE)?.length ?? 0;
  let sentiment: Classification["sentiment"] = neg && pos ? "mixed" : neg ? "negative" : pos ? "positive" : "neutral";
  // A nota informada pelo próprio cliente pesa mais que as palavras.
  if (rating != null) sentiment = rating <= 2 ? "negative" : rating >= 4 ? (neg ? "mixed" : "positive") : (neg ? "negative" : "neutral");
  const topic = WORDS.find(([, re]) => re.test(t))?.[0];
  const category = sentiment === "positive" ? "praise" : topic ?? "other";
  const urgency = SEVERE.test(t) || (rating === 1) ? "high" : sentiment === "negative" || sentiment === "mixed" ? "medium" : "low";
  const agrees = rating != null && (rating <= 2 ? neg > 0 : rating >= 4 ? pos > 0 : false);
  const confidence = agrees ? "high" : rating != null || neg + pos >= 2 ? "medium" : "low";
  return { category, sentiment, urgency, confidence };
}

const APOLOGY: Record<Category, string> = {
  delay: "o que aconteceu com o prazo", quality: "o que aconteceu com o produto", service: "a experiência no atendimento",
  price: "a sua percepção sobre o preço", proposal: "a sua experiência com o orçamento", praise: "", other: "o que você relatou",
};
/** Opções de resposta pública: sem nome, sem dado do pedido e sem promessa. */
export function replyOptions(c: Pick<Classification, "category" | "sentiment">, business: string): string[] {
  if (c.sentiment === "positive") return [
    `Muito obrigado pelo seu retorno! Toda a equipe da ${business} fica feliz em saber que a experiência foi boa.`,
    `Obrigado por compartilhar! Seu comentário nos ajuda a manter o cuidado em cada entrega. Equipe ${business}.`,
  ];
  if (c.sentiment === "neutral") return [
    `Obrigado pelo seu comentário. Se quiser contar mais detalhes, fale com a ${business} pelos nossos canais privados.`,
    `Agradecemos o retorno. Estamos à disposição nos canais de atendimento da ${business} para ouvir sugestões.`,
  ];
  const what = APOLOGY[c.category] || APOLOGY.other;
  return [
    `Obrigado por nos avisar. Sentimos muito por ${what}. Queremos entender o caso: fale com a ${business} por um canal privado para tratarmos com você.`,
    `Lamentamos ${what}. Já registramos o seu relato para apuração pela equipe da ${business}. Para proteger seus dados, seguimos a conversa em privado.`,
  ];
}

const UNAUTHORIZED = /\b(reembols\w+|estorn\w+|indeniz\w+|compensa\w+|ressarc\w+|desconto|cupom|gratis|brinde|troca(remos|mos) (o|a|seu|sua)|devolveremos|ate amanha|em ate \d+)/;
const PERSONAL = /[^\s@]+@[^\s@]+\.[a-z]{2,}|\d{3}\.?\d{3}\.?\d{3}-?\d{2}|(\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}-?\d{4}/i;
export const hasPersonalData = (text: string) => PERSONAL.test(text);
/** Motivo para não aprovar uma resposta pública; null = pode. */
export function replyProblem(body: string, authorLabel: string | null): string | null {
  const t = norm(body);
  if (UNAUTHORIZED.test(t) || hasCommitment(body)) return "A resposta promete preço, prazo, reembolso ou compensação. Trate isso em privado, com autorização.";
  if (PERSONAL.test(body)) return "A resposta traz e-mail, telefone ou documento. Dados privados ficam fora do canal público.";
  // Qualquer parte do nome, como palavra inteira.
  const words = new Set(t.split(/[^\p{L}]+/u));
  if (norm(authorLabel ?? "").split(/[^\p{L}]+/u).some((n) => n.length > 2 && !["das", "dos"].includes(n) && words.has(n))) return "A resposta cita o nome do autor. Não identifique a pessoa no canal público.";
  return null;
}
