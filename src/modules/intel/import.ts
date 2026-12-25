/** Linhas de CSV/XLSX -> sinais. Puro. */
import { fold, normalizeDocument, normalizeDomain } from "@/modules/radar/match";
import { isoDate } from "@/modules/radar/text";
import type { NewSignal } from "@/modules/signals/service";
import { candidateSchema, KIND_LABEL, KINDS } from "@/modules/signals/signal";

export const IMPORT_MAX = 500;
const HEADERS = {
  company: ["empresa", "nome", "razao social"], kind: ["tipo"], description: ["descricao", "fato"],
  date: ["data", "data do fato"], city: ["cidade"], source: ["fonte"], url: ["link", "url"],
  evidence: ["evidencia"], document: ["cnpj"], domain: ["site", "dominio"], published: ["publicado", "data de publicacao"],
};

export function rowsToSignals(rows: string[][]) {
  const [head, ...body] = rows;
  if (!head) throw new Error("Arquivo vazio.");
  const names = head.map((h) => fold(h));
  const at = (k: keyof typeof HEADERS) => names.findIndex((n) => HEADERS[k].includes(n));
  if (at("company") < 0 || at("description") < 0) throw new Error("Inclua as colunas Empresa e Descrição.");
  if (body.length > IMPORT_MAX) throw new Error(`Importe no máximo ${IMPORT_MAX} linhas por vez.`);
  const items: NewSignal[] = [];
  const errors: string[] = [];
  body.forEach((r, i) => {
    const get = (k: keyof typeof HEADERS) => (r[at(k)] ?? "").trim();
    const type = fold(get("kind"));
    const kind = !type ? "other" : KINDS.find((k) => k === type || fold(KIND_LABEL[k]) === type);
    const problem = (text: string) => void errors.push(`Linha ${i + 2}: ${text}`);
    if (!kind) return problem("tipo desconhecido.");
    // Lead de anúncio só entra pela integração.
    if (kind === "ad_lead") return problem("lead de anúncio não pode ser importado.");
    const c = candidateSchema.safeParse({
      kind, companyName: get("company"), description: get("description"), occursOn: get("date"), city: get("city"),
      sourceName: get("source") || "Planilha importada", sourceUrl: get("url"), evidence: get("evidence"), score: null,
    });
    if (!c.success) return problem(c.error.issues[0]?.message ?? "dados inválidos.");
    const published = get("published");
    if (published && !isoDate(published)) return problem("data de publicação inválida.");
    items.push({ ...c.data, companyDocument: normalizeDocument(get("document")), companyDomain: normalizeDomain(get("domain")),
      publishedOn: isoDate(published) });
  });
  return { items, errors };
}
