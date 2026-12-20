import { z } from "zod";
import { phoneE164 } from "@/lib/format";

export type CustomField = { key: string; label: string; type: "text" | "number" | "select"; required: boolean; options: string[] };
export type Variant = { name: string };

const slugify = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
export const toSlug = (s: string) => slugify(s).slice(0, 80);

/** Uma linha por variação. */
export const parseVariants = (text: string): Variant[] =>
  text.split("\n").map((l) => l.trim()).filter(Boolean).map((name) => ({ name }));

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

function validCheckDigits(d: string) {
  if (/^(\d)\1+$/.test(d)) return false;
  const digit = (base: string, weights: number[]) => {
    const r = weights.reduce((s, w, i) => s + Number(base[i]) * w, 0) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  if (d.length === 11) {
    return [9, 10].every((n) => digit(d, Array.from({ length: n }, (_, i) => n + 1 - i)) === Number(d[n]));
  }
  const w = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  return digit(d, w) === Number(d[12]) && digit(d, [6, ...w]) === Number(d[13]);
}
export const validDocument = (d: string) => (d.length === 11 || d.length === 14) && validCheckDigits(d);

const optional = (max: number) => z.string().trim().max(max).optional().default("");

export const quoteSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,40}$/),
  idempotency_key: z.string().uuid(),
  product: optional(80),
  page: optional(80),
  variant: optional(120),
  name: z.string().trim().min(2, "Informe seu nome.").max(120),
  company: optional(160),
  phone: z.string().trim().max(30).transform((v, ctx) => {
    const phone = phoneE164(v);
    if (!phone) ctx.addIssue({ code: "custom", message: "WhatsApp inválido: inclua o DDD." });
    return phone ?? "";
  }),
  quantity: optional(9).refine((v) => v === "" || /^[1-9]\d*$/.test(v), "Quantidade inválida."),
  city: optional(120),
  needed_by: optional(10).refine((v) => v === "" || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))), "Data inválida."),
  description: optional(2000),
  document: optional(20).transform((v) => v.replace(/\D/g, "")).refine((v) => v === "" || validDocument(v), "CPF/CNPJ inválido."),
});
export type QuoteInput = z.infer<typeof quoteSchema>;

type PublishedProduct = { variants: Variant[]; custom_fields: CustomField[] } | null;

/** Confere variação e campos configuráveis contra o que está publicado; devolve o texto a registrar. */
export function checkAgainstPublished(product: PublishedProduct, variant: string, values: Record<string, string>): string[] | { error: string } {
  if (!product) return variant ? { error: "Variação sem produto." } : [];
  const lines: string[] = [];
  if (variant) {
    if (!product.variants.some((v) => v.name === variant)) return { error: "Variação indisponível." };
    lines.push(`Variação: ${variant}`);
  }
  for (const f of product.custom_fields) {
    const value = (values[f.key] ?? "").trim().slice(0, 300);
    if (!value) {
      if (f.required) return { error: `Preencha "${f.label}".` };
      continue;
    }
    if (f.type === "select" && !f.options.includes(value)) return { error: `Opção inválida em "${f.label}".` };
    if (f.type === "number" && !Number.isFinite(Number(value.replace(",", ".")))) return { error: `"${f.label}" precisa ser um número.` };
    lines.push(`${f.label}: ${value}`);
  }
  return lines;
}
