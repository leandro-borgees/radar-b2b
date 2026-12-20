/** Conectores puros: texto -> eventos e participantes. */
import { parseHtml, select, textOf, type Node } from "./html";
import { decodeEntities, httpUrl, isoDate } from "./text";

export type EventInput = {
  name: string; edition?: string | null; organizer?: string | null; city?: string | null; state?: string | null;
  segment?: string | null; startsOn?: string | null; endsOn?: string | null; url?: string | null; publishedAt?: string | null;
};
export type ExhibitorInput = {
  company: string; document?: string | null; domain?: string | null; booth?: string | null;
  role?: string | null; evidenceUrl?: string | null;
};
export type Collected = { events: EventInput[]; exhibitors: ExhibitorInput[] };

/** Configuração por fonte (event_sources.config). */
export type SourceConfig = {
  records?: "events" | "exhibitors";
  /** Evento ao qual a lista de expositores pertence. */
  event?: EventInput;
  itemsPath?: string;
  fields?: Partial<Record<keyof EventInput | keyof ExhibitorInput, string>>;
  selectors?: { item?: string; name?: string; booth?: string; link?: string; website?: string };
  next_step?: string;
};

const MAX_ITEMS = 2000;
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, 300) : "") || null;
const at = (obj: unknown, path: string) => path.split(".").filter(Boolean)
  .reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);

export function parseJson(text: string, config: SourceConfig, base?: string): Collected {
  const data: unknown = JSON.parse(text);
  const items = at(data, config.itemsPath ?? "");
  if (!Array.isArray(items)) throw new Error("O caminho dos itens (itemsPath) não aponta para uma lista.");
  const f = config.fields ?? {};
  const get = (item: unknown, key: keyof EventInput | keyof ExhibitorInput) => str(at(item, f[key] ?? key));
  const out: Collected = { events: [], exhibitors: [] };
  for (const item of items.slice(0, MAX_ITEMS)) {
    if (config.records === "exhibitors") {
      const company = get(item, "company");
      if (company) out.exhibitors.push({ company, document: get(item, "document"), domain: get(item, "domain"),
        booth: get(item, "booth"), role: get(item, "role"), evidenceUrl: httpUrl(get(item, "evidenceUrl"), base) });
    } else {
      const name = get(item, "name");
      if (name) out.events.push({ name, edition: get(item, "edition"), organizer: get(item, "organizer"),
        city: get(item, "city"), state: get(item, "state"), segment: get(item, "segment"),
        startsOn: isoDate(get(item, "startsOn")), endsOn: isoDate(get(item, "endsOn")),
        url: httpUrl(get(item, "url"), base), publishedAt: isoDate(get(item, "publishedAt")) });
    }
  }
  return out;
}

export function parseRss(text: string, base?: string): EventInput[] {
  const blocks = text.match(/<(item|entry)[\s>][\s\S]*?(?:<\/\1>|$)/g) ?? [];
  return blocks.slice(0, MAX_ITEMS).flatMap((block) => {
    const tag = (name: string) => {
      const raw = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(block)?.[1] ?? "";
      const cdata = /<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)/.exec(raw);
      return (cdata ? cdata[1] : decodeEntities(raw)).trim();
    };
    const name = str(tag("title"));
    if (!name) return [];
    const link = tag("link") || /<link\b[^>]*?href=["']([^"']+)["']/.exec(block)?.[1];
    const published = new Date(tag("pubDate") || tag("published") || tag("updated"));
    // A data de publicação não é a data do evento.
    return [{ name, url: httpUrl(link && decodeEntities(link), base),
      publishedAt: Number.isNaN(published.getTime()) ? null : published.toISOString().slice(0, 10) }];
  });
}

export function parseIcal(text: string): EventInput[] {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const events: EventInput[] = [];
  let props: Record<string, { value: string; params: string }> | null = null;
  const value = (k: string) => str(props?.[k]?.value.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1"));
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") props = {};
    else if (line === "END:VEVENT" && props) {
      const startsOn = isoDate(value("DTSTART"));
      let endsOn = isoDate(value("DTEND"));
      // DTEND de dia inteiro é exclusivo.
      if (endsOn && /^\d{8}$/.test(props.DTEND.value) && startsOn && endsOn > startsOn)
        endsOn = new Date(Date.parse(endsOn) - 86_400_000).toISOString().slice(0, 10);
      const name = value("SUMMARY");
      const cn = /CN="?([^";:]+)/i.exec(props.ORGANIZER?.params ?? "")?.[1];
      if (name && events.length < MAX_ITEMS && props.STATUS?.value !== "CANCELLED")
        events.push({ name, startsOn, endsOn, city: value("LOCATION"), url: httpUrl(value("URL")), organizer: cn ?? null });
      props = null;
    } else if (props) {
      const m = /^([A-Z-]+)((?:;(?:[^";:]|"[^"]*")*)*):(.*)$/i.exec(line);
      if (m) props[m[1].toUpperCase()] = { params: m[2], value: m[3] };
    }
  }
  return events;
}

export function parseList(html: string, config: SourceConfig, base: string): ExhibitorInput[] {
  const s = config.selectors ?? {};
  if (!s.item) throw new Error("Configure o seletor dos itens da lista.");
  const first = (n: Node, selector?: string) => (selector ? select(n, selector)[0] : undefined);
  return select(parseHtml(html), s.item).slice(0, MAX_ITEMS).flatMap((item) => {
    const nameNode = s.name ? first(item, s.name) : item;
    const company = nameNode ? str(textOf(nameNode)) : null;
    if (!company) return [];
    const link = s.link ? first(item, s.link)?.attrs.href : item.attrs.href;
    const booth = first(item, s.booth);
    const website = httpUrl(first(item, s.website)?.attrs.href);
    return [{ company, booth: booth ? str(textOf(booth)) : null, evidenceUrl: httpUrl(link, base) ?? base,
      domain: website ? new URL(website).hostname : null }];
  });
}

export function parseSource(kind: "feed" | "api" | "public_list", body: string, config: SourceConfig, url: string): Collected {
  if (kind === "public_list") return { events: [], exhibitors: parseList(body, config, url) };
  const start = body.replace(/^﻿/, "").trimStart();
  if (start.startsWith("BEGIN:VCALENDAR")) return { events: parseIcal(start), exhibitors: [] };
  if (start.startsWith("<")) return { events: parseRss(start, url), exhibitors: [] };
  return parseJson(start, config, url);
}
