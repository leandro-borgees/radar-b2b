/** Fila de enriquecimento e importação. Puro: nada é completado por suposição. */
import { toCents } from "@/lib/format";
import { parseVariants } from "@/modules/site/form";
import { tiersOf, type CatalogProduct, type PriceTier } from "./rules";

export const GAPS = {
  photo: "Sem foto", price: "Sem preço", cost: "Sem custo", lead: "Sem prazo", min: "Quantidade mínima não confirmada",
} as const;
export type Gap = keyof typeof GAPS;

/** A coluna de mínimo nasce com 1, então 1 só vale depois de revisado. */
export function gaps(p: CatalogProduct): Gap[] {
  const c = p.commercial;
  const found: [Gap, boolean][] = [
    ["photo", !p.photos.length], ["price", !tiersOf(c?.price_tiers).length], ["cost", c?.cost_cents == null],
    ["lead", c?.supplier_lead_days == null], ["min", p.min_quantity === 1 && !c?.reviewed_at],
  ];
  return found.filter(([, missing]) => missing).map(([g]) => g);
}

/** Vazio = não informado (null). Valor ilegível é erro, nunca zero. */
export function optionalCents(input: string, label: string): number | null {
  if (!input.trim()) return null;
  const cents = toCents(input);
  if (cents === null) throw new Error(`Valor inválido em ${label}.`);
  return cents;
}
export function optionalInt(input: string, label: string, min = 0, max = 100000): number | null {
  if (!input.trim()) return null;
  const n = Number(input.trim());
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Número inválido em ${label}.`);
  return n;
}
/** "30" ou "30,5" (%) -> pontos-base. */
export function optionalBps(input: string, label: string): number | null {
  const bps = optionalCents(input.replace("%", ""), label);
  if (bps !== null && bps > 10000) throw new Error(`${label} deve estar entre 0 e 100%.`);
  return bps;
}
/** "50:12,00; 100:10,50" */
export function parseTiers(input: string): PriceTier[] {
  const tiers = input.split(/[;\n]/).map((s) => s.trim()).filter(Boolean).map((part) => {
    const [qty, price, extra] = part.split(":");
    const min_quantity = Number(qty?.trim()), unit_price_cents = toCents(price ?? "");
    if (extra !== undefined || !Number.isInteger(min_quantity) || min_quantity < 1 || !unit_price_cents) {
      throw new Error(`Faixa inválida: "${part}". Use quantidade:preço, por exemplo 50:12,00.`);
    }
    return { min_quantity, unit_price_cents };
  });
  if (new Set(tiers.map((t) => t.min_quantity)).size !== tiers.length) throw new Error("Há duas faixas com a mesma quantidade.");
  return tiers.sort((a, b) => a.min_quantity - b.min_quantity);
}
export const formatTiers = (tiers: PriceTier[]) =>
  tiers.map((t) => `${t.min_quantity}:${(t.unit_price_cents / 100).toFixed(2).replace(".", ",")}`).join("; ");

type Target = "product" | "commercial";
type Column = { key: string; label: string; names: string[]; target: Target; parse: (s: string, label: string) => unknown };
const asText = (s: string) => s.slice(0, 2000);
export const IMPORT_COLUMNS: Column[] = [
  { key: "description", label: "Descrição", names: ["descricao"], target: "product", parse: asText },
  { key: "material", label: "Material", names: ["material"], target: "product", parse: asText },
  { key: "variants", label: "Variações", names: ["variacoes"], target: "product", parse: (s) => parseVariants(s.split(";").join("\n")) },
  { key: "engraving_types", label: "Personalização", names: ["personalizacao", "gravacoes"], target: "product",
    parse: (s) => s.split(";").map((v) => v.trim().slice(0, 80)).filter(Boolean).slice(0, 20) },
  { key: "min_quantity", label: "Quantidade mínima", names: ["quantidade minima", "minimo"], target: "product", parse: (s, l) => optionalInt(s, l, 1) },
  { key: "available", label: "Disponível", names: ["disponivel"], target: "product", parse: (s, l) => {
    const v = fold(s);
    if (["sim", "s", "1"].includes(v)) return true;
    if (["nao", "n", "0"].includes(v)) return false;
    throw new Error(`${l}: use sim ou não.`);
  } },
  { key: "cost_cents", label: "Custo unitário", names: ["custo", "custo unitario"], target: "commercial", parse: optionalCents },
  { key: "price_tiers", label: "Faixas de preço", names: ["faixas", "faixas de preco"], target: "commercial", parse: parseTiers },
  { key: "technique", label: "Técnica", names: ["tecnica"], target: "commercial", parse: asText },
  { key: "supplier_lead_days", label: "Prazo fornecedor (dias)", names: ["prazo fornecedor", "prazo do fornecedor"], target: "commercial", parse: optionalInt },
  { key: "art_days", label: "Dias de arte", names: ["dias arte"], target: "commercial", parse: optionalInt },
  { key: "personalization_days", label: "Dias de personalização", names: ["dias personalizacao"], target: "commercial", parse: optionalInt },
  { key: "freight_note", label: "Frete", names: ["frete"], target: "commercial", parse: asText },
  { key: "min_margin_bps", label: "Margem mínima (%)", names: ["margem minima"], target: "commercial", parse: optionalBps },
  { key: "conditions", label: "Condições", names: ["condicoes"], target: "commercial", parse: asText },
];
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
export const IMPORT_HEADER = ["codigo", ...IMPORT_COLUMNS.map((c) => c.names[0])].join(";");
export const IMPORT_MAX = 500;

export type Change = {
  productId: string; code: string; name: string;
  product: Record<string, unknown>; commercial: Record<string, unknown>;
  diff: { label: string; from: string; to: string }[];
  /** Conferência do piso de margem (import-floor.ts). */
  floor?: { below: string[]; unknown: boolean };
};

function show(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return "não informado";
  if (key === "price_tiers") return formatTiers(tiersOf(value));
  if (key === "engraving_types") return (value as string[]).join(", ");
  if (key === "variants") return (value as { name: string }[]).map((v) => v.name).join(", ");
  if (key === "cost_cents" || key === "min_margin_bps") return (Number(value) / 100).toFixed(2).replace(".", ",");
  if (typeof value === "boolean") return value ? "sim" : "não";
  return String(value);
}

/** Casa pelo código. Célula vazia não altera; linha com erro é ignorada por inteiro; nada é criado. */
export function planImport(rows: string[][], products: CatalogProduct[]) {
  const [head, ...body] = rows;
  if (!head) throw new Error("Arquivo vazio.");
  const names = head.map(fold);
  const codeAt = names.findIndex((n) => ["codigo", "sku"].includes(n));
  if (codeAt < 0) throw new Error("Inclua a coluna codigo (SKU).");
  if (body.length > IMPORT_MAX) throw new Error(`Importe no máximo ${IMPORT_MAX} linhas por vez.`);
  const at = IMPORT_COLUMNS.map((c) => ({ ...c, index: names.findIndex((n) => c.names.includes(n)) })).filter((c) => c.index >= 0);
  if (!at.length) throw new Error("Nenhuma coluna de dados reconhecida.");
  const changes: Change[] = [], errors: string[] = [], seen = new Set<string>();
  body.forEach((row, i) => {
    const line = `Linha ${i + 2}`;
    const code = (row[codeAt] ?? "").trim();
    if (!code) return void errors.push(`${line}: sem código.`);
    if (seen.has(fold(code))) return void errors.push(`${line}: código ${code} repetido no arquivo.`);
    seen.add(fold(code));
    const matches = products.filter((p) => p.code && fold(p.code) === fold(code));
    if (matches.length !== 1) return void errors.push(`${line}: código ${code} ${matches.length ? "está em mais de um produto" : "não existe no catálogo"}.`);
    const p = matches[0];
    const change: Change = { productId: p.id, code, name: p.name, product: {}, commercial: {}, diff: [] };
    try {
      for (const col of at) {
        const raw = (row[col.index] ?? "").trim();
        if (!raw) continue;
        const value = col.parse(raw, col.label);
        const current = col.target === "product" ? p[col.key as keyof CatalogProduct] : p.commercial?.[col.key as keyof typeof p.commercial];
        const from = show(col.key, current), to = show(col.key, value);
        if (from === to) continue;
        change[col.target][col.key] = value;
        change.diff.push({ label: col.label, from, to });
      }
    } catch (e) {
      return void errors.push(`${line}: ${(e as Error).message}`);
    }
    if (change.diff.length) changes.push(change);
  });
  return { changes, errors };
}

export const MAP_KEYS = ["codigo", ...IMPORT_COLUMNS.map((c) => c.names[0])];

/** Sugestão de mapeamento: só o que o nome da coluna já reconhece; o resto fica "ignorar". */
export const guessMapping = (head: string[]) => head.map((h) => {
  const name = fold(h);
  if (["codigo", "sku"].includes(name)) return "codigo";
  return IMPORT_COLUMNS.find((c) => c.names.includes(name))?.names[0] ?? "";
});

/** Troca o cabeçalho pelo mapeamento escolhido; o resto da validação é o mesmo de planImport. */
export function remapHeader(rows: string[][], mapping: string[]) {
  const used = mapping.filter(Boolean);
  if (used.some((m) => !MAP_KEYS.includes(m))) throw new Error("Coluna de destino desconhecida.");
  if (new Set(used).size !== used.length) throw new Error("Duas colunas do arquivo apontam para o mesmo campo.");
  return [(rows[0] ?? []).map((_, i) => mapping[i] || `ignorar ${i + 1}`), ...rows.slice(1)];
}

/** Preço ou custo na lista: a confirmação precisa registrar a conferência da política comercial. */
export const changesPrices = (changes: Change[]) =>
  changes.some((c) => "price_tiers" in c.commercial || "cost_cents" in c.commercial);
