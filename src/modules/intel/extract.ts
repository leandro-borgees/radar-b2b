/** RSS ou página -> candidatos por regras. Puro. O texto coletado é dado, nunca instrução. */
import { parseHtml, select, textOf } from "@/modules/radar/html";
import { fold } from "@/modules/radar/match";
import { parseRss } from "@/modules/radar/parsers";
import { httpUrl } from "@/modules/radar/text";
import { candidateSchema, type Candidate, type Kind } from "@/modules/signals/signal";

export type Item = { title: string; url: string | null; publishedOn: string | null };
export type FeedConfig = { companyName?: string; city?: string; selector?: string };
const MAX = 200;

export function feedItems(kind: "rss" | "page", body: string, url: string, config: FeedConfig): Item[] {
  if (kind === "rss") {
    return parseRss(body, url).slice(0, MAX).map((e) => ({ title: e.name, url: e.url ?? null, publishedOn: e.publishedAt ?? null }));
  }
  const seen = new Set<string>();
  return select(parseHtml(body), config.selector || "a").slice(0, 2000).flatMap((n) => {
    const link = n.tag === "a" ? n : select(n, "a")[0];
    const title = textOf(n).slice(0, 300);
    if (title.length < 15 || seen.has(title) || seen.size >= MAX) return [];
    seen.add(title);
    return [{ title, url: httpUrl(link?.attrs.href, url) ?? url, publishedOn: null }];
  });
}

/** A primeira regra que casar vale. Aplicadas ao título sem acentos. */
const RULES: [Kind, RegExp][] = [
  ["inauguration", /\binaugur|\bnova (loja|unidade|sede|fabrica)\b|\babre (as portas|loja|unidade)/],
  ["anniversary", /\baniversario\b|\b(completa|celebra|comemora)\b.*\b\d+ anos\b/],
  ["franchise", /\bfranquia/],
  ["convention", /\bconvencao\b/],
  ["enrollment", /\bmatriculas\b/],
  ["hiring", /\bcontrata(cao|coes|ndo)?\b.*\b(vagas|pessoas|funcionarios)\b|\babre \d+ vagas\b/],
  ["exhibiting", /\b(expositor|vai expor|estara na feira|confirma presenca na feira)/],
  ["launch", /\blanca(mento)?\b/],
  ["expansion", /\bexpan(de|sao)\b|\bamplia\b/],
  ["campaign", /\bcampanha\b/],
];
const COMPANY = /^(?:.{0,30}?:\s*)?([\p{Lu}0-9][^:;|!?]{1,60}?)\s+(?:inaugura|abre|lan[cç]a|anuncia|celebra|comemora|completa|expande|contrata|amplia)(?![\p{L}])/u;

export type Extracted = { candidates: (Candidate & { publishedOn: string | null })[]; matched: number; unnamed: number };

export function extractCandidates(items: Item[], source: { name: string }, config: FeedConfig = {}): Extracted {
  const out: Extracted = { candidates: [], matched: 0, unnamed: 0 };
  for (const item of items) {
    const rule = RULES.find(([, re]) => re.test(fold(item.title)));
    if (!rule) continue;
    out.matched++;
    // Sem nome claro não há sinal: não se adivinha a empresa.
    const companyName = config.companyName?.trim() || COMPANY.exec(item.title)?.[1]?.trim();
    const c = companyName ? candidateSchema.safeParse({
      kind: rule[0], companyName, description: item.title.slice(0, 1000), occursOn: null, city: config.city ?? null,
      sourceName: source.name.slice(0, 120), sourceUrl: item.url, evidence: item.title.slice(0, 2000), score: null,
    }) : null;
    if (c?.success) out.candidates.push({ ...c.data, publishedOn: item.publishedOn });
    else out.unnamed++;
  }
  return out;
}
