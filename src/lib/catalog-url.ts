/** Utilitários genéricos que vazaram do site público, usados por módulos que não dependem dele. */
import { supabaseUrl } from "@/lib/env";
import type { Origin } from "@/modules/crm/types";

export const catalogUrl = (path: string) => `${supabaseUrl()}/storage/v1/object/public/catalog/${path}`;

export type Brand = { name?: string; color?: string; tagline?: string; intro?: string; logo_path?: string; whatsapp?: string; privacy_url?: string };

export type Variant = { name: string };

/** Uma linha por variação. */
export const parseVariants = (text: string): Variant[] =>
  text.split("\n").map((l) => l.trim()).filter(Boolean).map((name) => ({ name }));

export type CustomField = { key: string; label: string; type: "text" | "number" | "select"; required: boolean; options: string[] };

export type Product = {
  id: string; slug: string; code: string | null; name: string; description: string | null; material: string | null;
  variants: Variant[]; engraving_types: string[]; custom_fields: CustomField[]; photos: string[]; min_quantity: number; category_id: string | null;
};
export const PRODUCT_COLUMNS = "id,slug,code,name,description,material,variants,engraving_types,custom_fields,photos,min_quantity,category_id";

const slugify = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
export const toSlug = (s: string) => slugify(s).slice(0, 80);

/** Linha: "Rótulo | texto|numero|lista | obrigatorio | opção; opção". */
export function parseCustomFields(text: string): CustomField[] {
  const seen = new Set<string>();
  return text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const [label, type = "texto", required = "", options = ""] = line.split("|").map((p) => p.trim());
    const key = toSlug(label);
    if (!key || seen.has(key)) throw new Error(`Campo repetido ou sem nome: "${line}".`);
    seen.add(key);
    const kind = type === "lista" ? "select" : type === "numero" || type === "número" ? "number" : "text";
    const list = options.split(";").map((o) => o.trim()).filter(Boolean);
    if (kind === "select" && !list.length) throw new Error(`Informe as opções da lista "${label}".`);
    return { key, label, type: kind, required: /^obrigat/i.test(required), options: list };
  });
}
export const formatCustomFields = (fields: CustomField[]) =>
  fields.map((f) => [f.label, f.type === "select" ? "lista" : f.type === "number" ? "numero" : "texto",
    f.required ? "obrigatorio" : "opcional", f.options.join("; ")].join(" | ")).join("\n");

const TRACKING_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "campaign_id", "gclid", "gbraid", "wbraid", "fbclid"] as const;

/** Monta a origem apenas com as chaves conhecidas. O canal é inferido; nunca vem do cliente. */
export function parseOrigin(input: unknown): Origin {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const tracked: Partial<Record<(typeof TRACKING_KEYS)[number], string>> = {};
  for (const k of TRACKING_KEYS) {
    const v = source[k];
    if (typeof v === "string" && v.trim()) tracked[k] = v.trim().slice(0, 200);
  }
  const src = tracked.utm_source?.toLowerCase() ?? "";
  const paid = /cpc|ppc|paid|ads/.test(tracked.utm_medium?.toLowerCase() ?? "");
  // fbclid sozinho também aparece em links orgânicos, então não prova anúncio.
  const channel: Origin["channel"] =
    tracked.gclid || tracked.gbraid || tracked.wbraid || (src === "google" && paid) ? "google_ads"
    : ["instagram", "ig", "facebook", "meta"].includes(src) && paid ? "instagram_ads"
    : "site";
  return { channel, ...tracked };
}
