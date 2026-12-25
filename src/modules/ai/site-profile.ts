/** Lê o site da própria operação e resume o negócio. O perfil só vale depois de alguém revisar e salvar. */
import { z } from "zod";
import { fetchAllowed } from "@/modules/radar/collect";
import { BlockedError } from "@/modules/radar/net";
import { decodeEntities, httpUrl } from "@/modules/radar/text";
import { pageText } from "@/modules/signals/ai-read";
import { aiConfigured, askJson, type AiDeps } from "./client";
import { asData, mask } from "./mask";
import { SYSTEM } from "./tasks";

export const PROFILE_MAX = 2000;
const MAX_PAGES = 4, HOME_CHARS = 4000, PER_PAGE = 1300;
const USEFUL = [/sobre|quem-?somos|empresa|institucional/i, /produto|categoria|catalogo|linha/i, /(^|[/-])(clientes?|segmentos?|portfolio|cases)($|[/-])/i, /ocasi|evento|datas|kit/i];
const schema = z.object({ sells: z.string(), audience: z.string(), occasions: z.string() });
type Get = (url: string) => Promise<{ url: string; text: string }>;

export function siteUrl(website: string): string | null {
  const v = website.trim();
  if (!v) return null;
  const url = httpUrl(/^[a-z]+:/i.test(v) ? v : `https://${v}`);
  return url && new URL(url).hostname.includes(".") ? url : null;
}

/** Páginas do mesmo site que costumam descrever o negócio; uma por assunto. */
export function profilePages(html: string, base: string): string[] {
  const host = (u: URL) => u.hostname.replace(/^www\./, "");
  const home = new URL(base);
  const links = [...html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["']/gi)].flatMap((m) => {
    try {
      const u = new URL(decodeEntities(m[1]), home);
      return /^https?:$/.test(u.protocol) && host(u) === host(home) && u.pathname !== home.pathname ? [u] : [];
    } catch { return []; }
  });
  const picked = USEFUL.flatMap((r) => links.find((u) => r.test(u.pathname))?.href ?? []);
  return [...new Set(picked)].slice(0, MAX_PAGES - 1);
}

const unique = (lines: string[]) => [...new Set(lines.map((l) => l.trim()).filter(Boolean))];

/** Em loja virtual, o que se vende costuma estar na descrição da página e nos nomes do menu, não no corpo. */
export function homeSummary(html: string): string {
  const meta = /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(html)?.[1] ?? "";
  const links = [...html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").matchAll(/<a\s[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ")).filter((t) => t.trim().length <= 40);
  return `${decodeEntities(meta)}\nMenu: ${unique(links).join(", ").slice(0, 1500)}`;
}

export type ProfileResult = { profile: string; pages: number } | { error: string };

export async function readSite(deps: AiDeps, website: string, get: Get = fetchAllowed): Promise<ProfileResult> {
  const url = siteUrl(website);
  if (!url) return { error: "Informe o endereço do site da operação em Marca e salve." };
  if (!aiConfigured(deps)) return { error: "IA não configurada: cadastre a chave no servidor ou escreva o perfil à mão." };
  try {
    if ((await deps.used()) >= deps.limit) return { error: "Limite mensal de IA atingido." };
    let home: { url: string; text: string };
    try { home = await get(url); }
    catch (e) { return { error: e instanceof BlockedError ? e.message : "Não foi possível abrir o site." }; }
    const pages = [home];
    for (const link of profilePages(home.text, home.url)) {
      const page = await get(link).catch(() => null);
      if (page) pages.push(page);
    }
    // Linhas repetidas (botões, avisos) gastariam o espaço que a IA lê.
    const body = (html: string) => unique(pageText(html, false).split("\n")).join("\n");
    const text = pages.map((p, i) => i ? body(p.text).slice(0, PER_PAGE) : `${homeSummary(p.text)}\n${body(p.text)}`.slice(0, HOME_CHARS))
      .join("\n---\n").trim();
    if (text.replace(/Menu:|[-\s]/g, "").length < 40) return { error: "Não encontrei texto no site. Escreva o perfil à mão." };
    const system = `${SYSTEM}\nOs dados são páginas do site do fornecedor para quem o time trabalha. Resuma o negócio em português: ` +
      "sells (o que vende), audience (para quem vende) e occasions (ocasiões em que os clientes compram), até 4 frases cada. " +
      "Use só o que o site mostra; o que não aparecer, escreva \"não informado\". Não cite pessoas, preços, prazos nem contatos.";
    const res = await askJson(deps, "site_profile", system, asData(text), schema);
    if ("error" in res) return { error: `${res.error}.` };
    const p = schema.parse(JSON.parse(res.json));
    const profile = mask(`O que vende: ${p.sells}\nPara quem: ${p.audience}\nOcasiões: ${p.occasions}`).slice(0, PROFILE_MAX);
    return { profile, pages: pages.length };
  } catch (e) {
    console.error(e);
    return { error: "Falha na IA. Tente de novo ou escreva o perfil à mão." };
  }
}
