/** Regras puras de compras públicas. Nada é inventado: o que a fonte não traz fica como desconhecido. */
import { fold } from "@/modules/radar/match";

export const DEFAULT_TERMS = [
  "brinde", "kit", "ecobag", "caneta", "garrafa", "agenda", "squeeze", "caderno", "mochila", "camiseta", "boné", "copo", "caneca", "chaveiro", "sacola",
];
export const STATUSES = { new: "Novo", analyzing: "Em análise", pursuing: "Participando", discarded: "Descartado", closed: "Encerrado" } as const;
export const ELIGIBILITY = { unknown: "Não avaliada", estimated: "Estimada (não conferida)", verified: "Verificada por pessoa" } as const;
export const KINDS = { pca: "PCA", edital: "Edital", aviso: "Aviso de contratação direta", ata: "Ata", contrato: "Contrato" } as const;
/** Só edital e aviso recebem proposta e têm itens e documentos para atualizar. */
export const isNotice = (kind: string | null | undefined) => !kind || kind === "edital" || kind === "aviso";
export const CATEGORIES = { habilitacao: "Habilitação", entrega: "Entrega", especificacao: "Especificação", risco: "Risco" } as const;
export type Category = keyof typeof CATEGORIES;

export function parseTerms(input: string): string[] {
  const seen = new Map<string, string>();
  for (const raw of input.split(/[,;\n]/)) {
    const term = raw.trim().replace(/\s+/g, " ");
    if (term.length >= 3 && term.length <= 60) seen.set(fold(term), term);
  }
  return [...seen.values()].slice(0, 50);
}

/**
 * "kit" e "agenda" aparecem em muita compra sem relação com brindes (kit de reagente, agenda 2030,
 * agenda de eventos): sozinhos só valem com um destes contextos. Os demais termos não mudam.
 */
const CONTEXT: Record<string, RegExp> = {
  kit: new RegExp("(?<![a-z])kits?\\s+((de|do|para)\\s+)?(brindes?|promocion|personaliz|boas[- ]vindas|onboarding|escolar|estudante|aluno|" +
    "servidor|colaborador|funcionario|participante|congressista|evento|natal|ecologic|sustentave|institucion)|" +
    "(brindes?|personalizad|promocion)[^.;]{0,40}(?<![a-z])kits?(?![a-z])"),
  agenda: new RegExp("(?<![a-z])agendas?\\s+(personaliz|anual|anuais|escolar|executiva|diaria|permanente|de bolso|com logo|20(?!30)\\d\\d)|" +
    "(confeccao|fornecimento|aquisicao|impressao|compra)\\s+de\\s+([a-z]+,\\s*){0,4}agendas?(?![a-z])|^agendas?\\s*([,:;(-]|$)"),
};

/** Primeiro termo presente como palavra inteira (singular ou plural). */
export function matchTerm(text: string, terms: string[]): string | null {
  const t = fold(text);
  return terms.find((term) => {
    let base = fold(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (base.length > 3 && base.endsWith("s")) base = base.slice(0, -1);
    if (CONTEXT[base]) return CONTEXT[base].test(t);
    return new RegExp(`(?<![a-z0-9])${base}(s|es)?(?![a-z0-9])`).test(t);
  }) ?? null;
}

export type Item = {
  number: number | null; description: string; quantity: number | null; unit: string | null;
  unit_cents: number | null; total_cents: number | null; confidential: boolean;
};
export type Doc = { type: "document"; title: string; url: string; kind: string | null };
export type Requirement = { type: "requirement"; category: Category; text: string; ref: string; quote: string | null; by: "ai" | "person" };
/** A coluna `requirements` guarda documentos e requisitos; cada requisito aponta o documento. */
export const documentsOf = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is Doc => v?.type === "document") : []);
export const requirementsOf = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is Requirement => v?.type === "requirement") : []);

export function unknownsOf(t: { kind?: string; items: unknown; requirements: unknown; estimated_cents: unknown; closes_at: unknown }): string[] {
  const items = Array.isArray(t.items) ? (t.items as Item[]) : [];
  // Em PCA, ata e contrato não há proposta a preparar: só itens e valor.
  if (!isNotice(t.kind)) return [!items.length && "itens", t.estimated_cents == null && "valor"].filter((v): v is string => Boolean(v));
  const has = (c: Category) => requirementsOf(t.requirements).some((r) => r.category === c);
  return [
    !items.length && "itens",
    (!items.length || items.some((i) => i.quantity === null)) && "quantidade",
    !documentsOf(t.requirements).length && "documentos",
    t.estimated_cents == null && "valor estimado",
    !t.closes_at && "data de encerramento",
    !has("habilitacao") && "requisitos de habilitação",
    !has("entrega") && "local e prazo de entrega",
  ].filter((v): v is string => Boolean(v));
}

export type Change = { at: string; field: string; before: string | null; after: string | null };
export const changesOf = (value: unknown) => (Array.isArray(value) ? (value as Change[]) : []);
export const CLOSING_MARK = "alerta de fechamento";
export const FIELD_LABEL: Record<string, string> = {
  object: "objeto", closes_at: "encerramento das propostas", estimated_cents: "valor estimado", items: "itens", documents: "documentos", situation: "situação",
};

export const daysLeft = (closesAt: string | null | undefined, now = new Date()) =>
  closesAt ? Math.floor((Date.parse(closesAt) - now.getTime()) / 86_400_000) : null;

export type Snapshot = { object: string; closes_at: string | null; estimated_cents: number | null };
/** Diferenças entre o registro salvo e o publicado agora. Ausência na fonte não apaga o que havia. */
export function diffTender(before: Snapshot, after: Snapshot, at: string): Change[] {
  const out: Change[] = [];
  const add = (field: string, a: unknown, b: unknown) => out.push({ at, field, before: a == null ? null : String(a), after: b == null ? null : String(b) });
  if (before.object !== after.object) add("object", before.object, after.object);
  if (after.closes_at && Date.parse(before.closes_at ?? "") !== Date.parse(after.closes_at)) {
    add("closes_at", before.closes_at && new Date(before.closes_at).toISOString(), new Date(after.closes_at).toISOString());
  }
  if (after.estimated_cents != null && Number(before.estimated_cents ?? NaN) !== after.estimated_cents) {
    add("estimated_cents", before.estimated_cents, after.estimated_cents);
  }
  return out;
}

/** Só aceita requisito cujo trecho citado exista de fato no texto enviado à IA. */
export function groundedRequirements(source: string, ref: string, found: { category: Category; text: string; quote: string }[]): Requirement[] {
  const norm = (s: string) => fold(s).replace(/\s+/g, " ").trim();
  const haystack = norm(source);
  return found.filter((r) => r.text.trim() && norm(r.quote).length >= 10 && haystack.includes(norm(r.quote)))
    .slice(0, 40).map((r) => ({ type: "requirement", category: r.category, text: r.text.trim().slice(0, 500), ref, quote: r.quote.slice(0, 500), by: "ai" }));
}
