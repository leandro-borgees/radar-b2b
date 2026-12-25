/** Leitura de e-mail, telefone e links em HTML público. Funções puras. */
import { phoneE164 } from "@/lib/format";
import { normalizeDomain } from "@/modules/radar/match";

const FREEMAIL = /@(gmail|hotmail|outlook|yahoo|uol|bol|terra|live|icloud)\./;
const IGNORE = /(no-?reply|nao-?responda|privacidade|privacy|lgpd|dpo@|prote[cç][aã]o|dados@|imprensa|government|assessoria|curricul|trabalhe|recrutamento|vagas@|sentry|wixpress|example|seuemail|seu@|\.(png|jpe?g|gif|webp|svg)$)/;
const RANK = [/^compras/, /^(marketing|mkt)/, /^eventos/, /^comercial/, /^vendas/, /^(contato|contact|atendimento|faleconosco)/];

const decode = (html: string) => html.replace(/&#0*64;|&#x40;|%40/gi, "@").replace(/&#0*46;|&#x2e;/gi, ".").replace(/&amp;/g, "&");
const unique = <T>(list: T[]) => [...new Set(list)];
const rank = (e: string) => { const i = RANK.findIndex((r) => r.test(e)); return i < 0 ? RANK.length : i; };

/** Só endereços do próprio domínio, ou de provedor comum quando a página o oferece em mailto. */
export function emails(html: string, domain: string): string[] {
  const text = decode(html).toLowerCase();
  const linked = new Set([...text.matchAll(/mailto:\s*([^"'?<>\s]+)/g)].map((m) => m[1]));
  const found = text.match(/[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [];
  return unique(found.filter((e) => {
    if (IGNORE.test(e)) return false;
    const host = e.split("@")[1];
    return host === domain || host.endsWith(`.${domain}`) || (linked.has(e) && FREEMAIL.test(e));
  })).sort((a, b) => rank(a) - rank(b));
}

export type Method = "mailto" | "tel" | "wa_link" | "text";
/** Onde e como um valor foi lido: vira a evidência do campo. */
export type Hit = { field: "email" | "phone"; value: string; pageUrl: string; method: Method; commercial: boolean };

const visible = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ");

/** Links tel: e WhatsApp e números escritos com DDD entre parênteses. Só Brasil. */
function phoneMatches(html: string): { value: string; method: Method; commercial: boolean }[] {
  const text = decode(html), plain = visible(text);
  const scan = (source: string, re: RegExp, method: Method) => [...source.matchAll(re)].map((m) => ({
    raw: m[1] ?? m[0], method,
    // "Comercial", "Vendas" ou "Compras" escrito logo antes do número.
    commercial: /(comercial|vendas|compras|or[cç]amentos?)[^\d]{0,30}$/i.test(
      visible(source.slice(Math.max(0, m.index - 80), m.index)).replace(/<[^>]*$/, "")),
  }));
  return [
    ...scan(text, /(?:wa\.me\/|whatsapp\.com\/send\/?\?phone=)\+?(\d{10,13})/gi, "wa_link"),
    ...scan(text, /href=["']tel:([^"']+)["']/gi, "tel"),
    ...scan(plain, /\(\d{2}\)\s?(?:9\s?)?\d{4}[-.\s]?\d{4}\b/g, "text"),
  ].flatMap(({ raw, ...m }) => {
    const p = phoneE164(raw.replace(/\D/g, "").replace(/^0+/, ""));
    return p && /^55[1-9]{2}(9\d{8}|[2-5]\d{7})$/.test(p) && !/(\d)\1{7,}$/.test(p) ? [{ value: p, ...m }] : [];
  });
}

export const phones = (html: string): string[] => unique(phoneMatches(html).map((m) => m.value));

/** Valores de várias páginas, cada um com a página em que apareceu primeiro. */
export function hits(pages: { url: string; text: string }[], domain: string): Hit[] {
  const out = new Map<string, Hit>();
  for (const page of pages) {
    const linked = new Set([...decode(page.text).toLowerCase().matchAll(/mailto:\s*([^"'?<>\s]+)/g)].map((m) => m[1]));
    for (const value of emails(page.text, domain)) {
      if (!out.has(value)) out.set(value, { field: "email", value, pageUrl: page.url, method: linked.has(value) ? "mailto" : "text", commercial: false });
    }
    for (const m of phoneMatches(page.text)) {
      const seen = out.get(m.value);
      if (!seen) out.set(m.value, { field: "phone", pageUrl: page.url, ...m });
      else if (m.commercial) seen.commercial = true;
    }
  }
  const all = [...out.values()];
  return [...all.filter((h) => h.field === "email").sort((a, b) => rank(a.value) - rank(b.value)), ...all.filter((h) => h.field === "phone")];
}

const links = (html: string, base: string) => [...html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["']/gi)].flatMap((m) => {
  try { const u = new URL(decode(m[1]), base); return /^https?:$/.test(u.protocol) ? [u] : []; } catch { return []; }
});

/** Páginas de contato do mesmo site. */
export function contactPages(html: string, base: string): string[] {
  const host = normalizeDomain(new URL(base).hostname);
  return unique(links(html, base).filter((u) => normalizeDomain(u.hostname) === host && /contato|contact|fale/i.test(u.pathname))
    .map((u) => u.href)).slice(0, 2);
}

/** Site oficial na página do expositor: só quando há um único domínio externo, para não errar de empresa. */
export function officialSite(html: string, base: string): string | null {
  const own = new URL(base).hostname.split(".").slice(-3).join(".");
  const found = unique(links(html, base)
    .filter((u) => !u.hostname.endsWith(own) && !/(google|gstatic|gmpg\.org|wordpress|w3\.org|schema\.org|hubev|apple\.com|goo\.gl|bit\.ly)/.test(u.hostname))
    .map((u) => normalizeDomain(u.hostname)).filter((d): d is string => !!d));
  return found.length === 1 ? found[0] : null;
}
