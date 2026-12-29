import { z } from "zod";

export type Channel = "google_search" | "instagram";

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
