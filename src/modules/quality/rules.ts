/**
 * Fiscal de qualidade (R3-15): regras puras e determinísticas sobre o texto que vai sair.
 * Não usa IA. Supressão, permissão, cota, emergência e margem continuam nos pontos que já as
 * conferem; aqui só o conteúdo, o destinatário e a repetição.
 */
export type Severity = "hard" | "soft";
export type Origin = "human" | "automated";
export type Result = "APROVADO" | "CORRIGIR" | "REVISAO_HUMANA" | "BLOQUEADO";
export const RESULT_LABEL: Record<Result, string> = {
  APROVADO: "Aprovado tecnicamente", CORRIGIR: "Corrigir", REVISAO_HUMANA: "Revisão humana", BLOQUEADO: "Bloqueado",
};
export const RULES = {
  destinatario: ["Destinatário inválido", "Corrija o cadastro do contato."],
  link_perigoso: ["Link perigoso", "Troque pelo endereço oficial, com https e domínio legível."],
  link_duvidoso: ["Link sem https ou encurtado", "Use o endereço completo com https."],
  segredo: ["Senha ou chave de acesso no texto", "Apague a credencial e troque-a se já foi exposta."],
  cartao: ["Número de cartão no texto", "Apague o número: cartão nunca vai por mensagem."],
  cpf: ["CPF no texto", "Retire o documento da mensagem."],
  campo_vazio: ["Campo do modelo não preenchido", "Preencha o campo antes de enviar."],
  preco: ["Preço sem origem nos dados", "Use o valor de uma proposta publicada ou retire o preço."],
  desconto: ["Desconto ou gratuidade sem origem nos dados", "Retire a promessa ou registre-a numa proposta ou na base aprovada."],
  margem: ["Desconto sem margem que o sustente", "Retire a promessa ou complete custo e preço dos produtos no catálogo."],
  prazo: ["Prazo sem origem nos dados", "Retire o prazo ou use o da proposta ou da base aprovada."],
  garantia: ["Promessa de garantia ou de menor preço", "Reescreva sem prometer o que não está comprovado."],
  repetida: ["Mensagem repetida para o mesmo destinatário", "Mude o texto ou espere antes de repetir."],
  proposta: ["Proposta fora das condições de envio", "Publique uma nova versão conferida e envie a partir dela."],
  revisao_ia: ["Ponto apontado pela revisão por IA", "Confira o trecho: a IA é um segundo olhar e não autoriza nada."],
  remoto: ["Estado na plataforma diferente do pedido", "Confira no gerenciador, corrija e confira de novo pela tela da campanha."],
} as const;
export type Rule = keyof typeof RULES;
export type Finding = { rule: Rule; severity: Severity; evidence: string; fix: string };

/** O que os dados sustentam: valores (centavos) e textos aprovados. */
export type Backing = { amounts: number[]; texts: string[] };

export const finding = (rule: Rule, severity: Severity, evidence = ""): Finding =>
  ({ rule, severity, evidence: redact(evidence).slice(0, 120), fix: RULES[rule][1] });

export function redact(text: string) {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[e-mail]")
    .replace(/(sk-|EAA|Bearer\s+)[\w-]{8,}/g, "[credencial]")
    .replace(/(senha|password|token)\s*[:=]\s*\S+/gi, "$1: [oculto]")
    .replace(/\d(?:[ .()/-]?\d){7,}/g, "[número]");
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ");

function luhn(d: string) {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}
function isCpf(d: string) {
  if (/^(\d)\1{10}$/.test(d)) return false;
  const digit = (len: number) => ([...d.slice(0, len)].reduce((t, x, i) => t + Number(x) * (len + 1 - i), 0) * 10) % 11 % 10;
  return digit(9) === Number(d[9]) && digit(10) === Number(d[10]);
}

const LINK = /\b(?:https?:\/\/|www\.|(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd|cutt\.ly|rb\.gy|ow\.ly|encurtador\.com\.br)\/)[^\s<>"']+|\b(?:javascript|vbscript|file):[^\s]+|\bdata:[a-z]+\/[^\s]+/gi;
const SHORTENERS = /^(bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd|cutt\.ly|rb\.gy|ow\.ly|encurtador\.com\.br)$/;

function linkFindings(text: string, trustedHosts: string[]) {
  const out: Finding[] = [];
  for (const raw of text.match(LINK) ?? []) {
    const link = raw.replace(/[).,;:!?]+$/, "");
    if (/^(javascript|vbscript|file|data):/i.test(link)) { out.push(finding("link_perigoso", "hard", link.split(":")[0] + ":")); continue; }
    let url: URL;
    try { url = new URL(/^[a-z]+:/i.test(link) ? link : `https://${link}`); } catch { out.push(finding("link_perigoso", "hard", link)); continue; }
    if (trustedHosts.includes(url.host)) continue;
    const host = url.hostname;
    if (url.username || url.password || /^[\d.]+$/.test(host) || host.startsWith("[") || /(^|\.)xn--/.test(host)) {
      out.push(finding("link_perigoso", "hard", host));
    } else if (url.protocol === "http:" || SHORTENERS.test(host)) out.push(finding("link_duvidoso", "soft", host));
  }
  return out;
}

const cents = (value: string) => Math.round(Number(value.replace(/\./g, "").replace(",", ".")) * 100);
const NUMBER = String.raw`(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)`;
const MONEY = new RegExp(`R\\$\\s*${NUMBER}|(?<![\\d.,])${NUMBER}\\s*reais\\b`, "g");
export const amountsIn = (text: string) =>
  [...text.matchAll(MONEY)].map((m) => ({ text: m[0], cents: cents(m[1] ?? m[2]) }));

// Sobre o texto sem acentos. O 1º grupo é o trecho que precisa existir nos dados aprovados.
const DISCOUNT = [/(\d{1,2}(?:,\d)? ?(?:%|por cento) ?(?:de )?(?:desconto|off))/g, /(desconto de \d{1,2}(?:,\d)? ?(?:%|por cento))/g,
  /(frete (?:gratis|por nossa conta|cortesia))/g, /\b((?:sai|vai|fica) de graca|totalmente gratis|sem custo (?:nenhum|algum|adicional))/g];
const DEADLINE = [/\b(?:entreg\w+|pront\w+|envi\w+|despach\w+|cheg\w+|prazo)\b[^.!?\n]{0,40}?\b((?:\d{1,3}) ?(?:horas?|dias?|semanas?)|hoje|amanha|dia \d{1,2}(?:\/\d{1,2})?|ate \d{1,2}\/\d{1,2})/g,
  /\b(entrega (?:imediata|garantida|expressa))/g];
const GUARANTEE = /\b(garantimos|garantid[oa]s?|menor preco|melhor preco)\b/g;

// Gratuidade sem percentual possível: o custo (frete, por exemplo) não está no catálogo.
const FREE = /frete (?:gratis|por nossa conta|cortesia)|(?:sai|vai|fica) de graca|totalmente gratis/;
const OFFER = /\bdescontos?\b|\bcupo(?:m|ns)\b|\d ?(?:%|por cento) ?off\b|\bem promocao\b|\b(?:super|aproveite a|ganhe a|nossa) promocao\b|\bpromoc(?:ao|oes) (?:de (?:natal|fim de ano|aniversario|lancamento|verao|inverno|black friday)|especia\w+|imperd\w+|exclusiv\w+|relampago|valid\w+)/;
/** Promessas de desconto no texto; `bps` só quando há percentual na mesma frase, `free` para gratuidade. */
export function discountClaims(text: string): { evidence: string; bps: number | null; free: boolean }[] {
  return fold(text.replace(LINK, " ").replace(/\n/g, "; ")).split(/[.!?](?= |$)|;/).flatMap((phrase) => {
    const free = FREE.exec(phrase), offer = OFFER.exec(phrase.replace(/\bsem (?:descontos?|promocao)\b/g, ""));
    if (!free && !offer) return [];
    const percents = [...phrase.matchAll(/(\d{1,2}(?:,\d)?) ?(?:%|por cento)/g)].map((m) => Math.round(Number(m[1].replace(",", ".")) * 100));
    return [
      ...free ? [{ evidence: free[0], bps: null, free: true }] : [],
      ...offer ? [{ evidence: phrase.trim().slice(0, 80), bps: percents.length ? Math.max(...percents) : null, free: false }] : [],
    ];
  });
}

export function checkContent(text: string, o: { origin: Origin; backing?: Backing; trustedHosts?: string[] }): Finding[] {
  const backing = o.backing ?? { amounts: [], texts: [] };
  const out = linkFindings(text, o.trustedHosts ?? []);
  const plain = text.replace(LINK, " ");

  const secret = /\bsk-[\w-]{16,}|\bEAA[A-Za-z0-9]{30,}|\bBearer\s+[\w.-]{20,}|\b(?:senha|password)\s*[:=]\s*\S{4,}/i.exec(plain);
  if (secret) out.push(finding("segredo", "hard", "[credencial]"));
  for (const m of plain.matchAll(/(?<!\d[ -]?)(?:\d[ -]?){14,15}\d(?![ -]?\d)/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (/^[3-6]/.test(digits) && luhn(digits)) out.push(finding("cartao", "hard", "[cartão]"));
  }
  for (const m of plain.matchAll(/(?<![\d.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)|\bCPF\D{0,8}(\d{11})(?!\d)/gi)) {
    if (isCpf((m[1] ?? m[0]).replace(/\D/g, ""))) out.push(finding("cpf", o.origin === "automated" ? "hard" : "soft", "[CPF]"));
  }
  const blank = /\{\{?[\p{L}\d_ ]{1,30}\}?\}|\[(?:nome|empresa|pre[cç]o|valor|data|prazo)\]/iu.exec(plain);
  if (blank) out.push(finding("campo_vazio", "soft", blank[0]));

  const approved = backing.texts.map(fold);
  const amounts = new Set([...backing.amounts, ...backing.texts.flatMap((t) => amountsIn(t).map((a) => a.cents))]);
  const price = amountsIn(plain).find((a) => !amounts.has(a.cents));
  if (price) out.push(finding("preco", "soft", price.text));

  const folded = fold(plain);
  const unbacked = (patterns: RegExp[], rule: Rule) => {
    for (const p of patterns) for (const m of folded.matchAll(p)) {
      // Fronteira à esquerda: "5 dias" não é sustentado por "15 dias".
      const claim = new RegExp(`(?<![\\d,])${m[1].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?!\\d)`);
      if (!approved.some((t) => claim.test(t))) return out.push(finding(rule, "soft", m[1]));
    }
  };
  unbacked(DISCOUNT, "desconto");
  unbacked(DEADLINE, "prazo");
  unbacked([GUARANTEE], "garantia");
  return out;
}

export const validRecipient = (channel: "whatsapp" | "email" | "webchat", to: string) =>
  channel === "webchat" ? to.startsWith("web:") : channel === "email" ? /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(to) : /^\d{8,15}$/.test(to);

/** Pessoa: regra branda só avisa. Automático: regra branda retém. Regra crítica bloqueia os dois. */
export function verdict(findings: Finding[], origin: Origin): Result {
  if (findings.some((f) => f.severity === "hard")) return "BLOQUEADO";
  if (!findings.length || origin === "human") return "APROVADO";
  return findings.every((f) => f.rule === "repetida" || f.rule === "campo_vazio") ? "CORRIGIR" : "REVISAO_HUMANA";
}
