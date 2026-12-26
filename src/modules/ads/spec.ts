import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { instagramViolations } from "./placements";

export type Channel = "google_search" | "instagram";

export const SUGGESTED_KEYWORDS = ["garrafas personalizadas para eventos", "squeeze personalizado em atacado"];

const lines = z.array(z.string().trim().min(1));
/** Peça aprovada do estúdio usada no anúncio; entra no spec e, portanto, no hash da aprovação. */
const studioRef = z.object({ assetId: z.string(), version: z.number().int(), hash: z.string(), texts: z.array(z.string()) });
export type StudioRef = z.infer<typeof studioRef>;

/** Imagem aprovada no estúdio: `sha256` é dos bytes do arquivo, então a aprovação cobre a imagem exata. */
const studioImage = z.object({ assetId: z.string(), version: z.number().int(), sha256: z.string() });
export type StudioImage = z.infer<typeof studioImage>;

export const googleSpecSchema = z.object({
  geoTargetIds: z.array(z.string()).default([]),
  languageId: z.string().default("1014"),
  searchPartners: z.boolean().default(false),
  cpcBidCents: z.number().int().nonnegative().default(0),
  negatives: lines.default([]),
  adGroups: z.array(z.object({
    name: z.string().trim(),
    keywords: lines.default([]),
    negatives: lines.default([]),
    finalUrl: z.string().trim(),
    path1: z.string().trim().default(""),
    path2: z.string().trim().default(""),
    headlines: lines.default([]),
    descriptions: lines.default([]),
  })).default([]),
  studio: studioRef.optional(),
});
export type GoogleSpec = z.infer<typeof googleSpecSchema>;

export const instagramSpecSchema = z.object({
  destination: z.enum(["website", "whatsapp"]).default("website"),
  linkUrl: z.string().trim().default(""),
  primaryText: z.string().trim().default(""),
  headline: z.string().trim().default(""),
  imageHash: z.string().trim().default(""),
  imageUrl: z.string().trim().default(""),
  countries: z.array(z.string()).default(["BR"]),
  ageMin: z.number().int().default(18),
  ageMax: z.number().int().default(65),
  // Gravados explicitamente: posicionamento automático nunca é aceito.
  publisher_platforms: z.array(z.string()).default([]),
  instagram_positions: z.array(z.string()).default([]),
  studio: studioRef.optional(),
  studioImage: studioImage.optional(),
}).passthrough();
export type InstagramSpec = z.infer<typeof instagramSpecSchema>;

export type Keyword = { text: string; matchType: "EXACT" | "PHRASE" | "BROAD" };

/** [exata], "frase", ampla. */
export function parseKeyword(line: string): Keyword {
  const s = line.trim();
  if (s.startsWith("[") && s.endsWith("]")) return { text: s.slice(1, -1).trim(), matchType: "EXACT" };
  if (s.length > 1 && s.startsWith('"') && s.endsWith('"')) return { text: s.slice(1, -1).trim(), matchType: "PHRASE" };
  return { text: s, matchType: "BROAD" };
}

const isHttps = (u: string) => {
  try { return new URL(u).protocol === "https:"; } catch { return false; }
};
const unique = (list: string[]) => new Set(list.map((s) => s.toLowerCase())).size === list.length;

export const WHATSAPP_BLOCK_REASON =
  "Anúncio de clique para WhatsApp restrito ao Instagram não foi confirmado na documentação da Meta. " +
  "Publicação bloqueada; use destino Site.";

export function validateGoogle(s: GoogleSpec): string[] {
  const e: string[] = [];
  if (!s.geoTargetIds.length) e.push("Informe ao menos uma localização (sem ela o anúncio valeria para o mundo todo).");
  if (s.geoTargetIds.some((g) => !/^\d+$/.test(g))) e.push("Localização deve ser o ID numérico (geo target).");
  if (!/^\d+$/.test(s.languageId)) e.push("ID de idioma inválido.");
  if (s.cpcBidCents <= 0) e.push("Informe o CPC máximo.");
  if (!s.adGroups.length) e.push("Crie ao menos um grupo de anúncios.");
  if (!unique(s.adGroups.map((g) => g.name))) e.push("Grupos não podem repetir o nome.");
  for (const g of s.adGroups) {
    const p = `Grupo "${g.name || "sem nome"}": `;
    if (!g.name) e.push(p + "informe o nome.");
    if (!g.keywords.length) e.push(p + "informe palavras-chave.");
    if (!isHttps(g.finalUrl)) e.push(p + "destino deve ser uma URL https.");
    if (g.headlines.length < 3 || g.headlines.length > 15) e.push(p + "use de 3 a 15 títulos.");
    if (g.headlines.some((h) => h.length > 30)) e.push(p + "título com mais de 30 caracteres.");
    if (!unique(g.headlines)) e.push(p + "títulos repetidos.");
    if (g.descriptions.length < 2 || g.descriptions.length > 4) e.push(p + "use de 2 a 4 descrições.");
    if (g.descriptions.some((d) => d.length > 90)) e.push(p + "descrição com mais de 90 caracteres.");
    if (!unique(g.descriptions)) e.push(p + "descrições repetidas.");
    if (g.path1.length > 15 || g.path2.length > 15) e.push(p + "caminho com mais de 15 caracteres.");
    if (g.path2 && !g.path1) e.push(p + "caminho 2 exige caminho 1.");
  }
  return e;
}

export function validateInstagram(s: InstagramSpec): string[] {
  const e = instagramViolations(s);
  if (s.destination === "whatsapp") e.push(WHATSAPP_BLOCK_REASON);
  else if (!isHttps(s.linkUrl)) e.push("Destino deve ser uma URL https.");
  if (!s.primaryText) e.push("Informe o texto principal.");
  if (!s.studioImage && !s.imageHash && !isHttps(s.imageUrl)) e.push("Use uma imagem aprovada do estúdio, o hash da imagem na conta de anúncios ou uma URL https.");
  if (!s.countries.length || s.countries.some((c) => !/^[A-Z]{2}$/.test(c))) e.push("Países: use siglas de 2 letras.");
  if (s.ageMin < 18 || s.ageMax > 65 || s.ageMin > s.ageMax) e.push("Idade deve ficar entre 18 e 65.");
  return e;
}

export function validateCampaign(c: { channel: Channel; daily_budget_cents: number; spec: unknown }): string[] {
  const e = c.daily_budget_cents > 0 ? [] : ["Informe o orçamento diário."];
  if (c.channel === "google_search") {
    const p = googleSpecSchema.safeParse(c.spec);
    return [...e, ...(p.success ? validateGoogle(p.data) : ["Rascunho com campos inválidos."])];
  }
  const p = instagramSpecSchema.safeParse(c.spec);
  return [...e, ...(p.success ? validateInstagram(p.data) : ["Rascunho com campos inválidos."])];
}

/** JSON com chaves ordenadas: o jsonb do banco não preserva a ordem. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export type Hashable = {
  channel: string; name: string; connection_id: string | null; daily_budget_cents: number; spec: unknown;
};
/** Tudo que muda o que será gasto ou onde. Recalculado na publicação. */
export const specHash = (c: Hashable) => sha256(canonical({
  channel: c.channel, name: c.name, connection_id: c.connection_id,
  daily_budget_cents: Number(c.daily_budget_cents), spec: c.spec,
}));
