/** CSV: detecta ";" , "," ou tab; aspas, quebras de linha e BOM. */
import type { ExhibitorInput } from "./parsers";
import { httpUrl } from "./text";

export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, "");
  const header = text.slice(0, text.search(/\r|\n|$/));
  const sep = [";", "\t", ","].map((c) => [c, header.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      rows.push([...row, cell]); row = []; cell = "";
    } else cell += c;
  }
  if (quoted) throw new Error("CSV com aspas não fechadas.");
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((r) => r.some((v) => v.trim()));
}

const HEADERS: Record<keyof ExhibitorInput, string[]> = {
  company: ["empresa", "expositor", "nome", "razao social", "company"],
  document: ["cnpj", "cpf", "documento"],
  domain: ["dominio", "site", "website"],
  booth: ["estande", "stand", "booth"],
  role: ["papel", "tipo"],
  evidenceUrl: ["evidencia", "link", "url"],
};
export const MAX_IMPORT = 500;

export function rowsToExhibitors(rows: string[][]) {
  const [head, ...body] = rows;
  if (!head) throw new Error("Arquivo vazio.");
  const names = head.map((h) => h.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase());
  const index = Object.fromEntries(Object.entries(HEADERS).map(([key, options]) =>
    [key, names.findIndex((n) => options.includes(n))])) as Record<keyof ExhibitorInput, number>;
  if (index.company < 0) throw new Error("Inclua uma coluna Empresa (ou Expositor).");
  if (body.length > MAX_IMPORT) throw new Error(`Importe no máximo ${MAX_IMPORT} linhas por vez.`);
  const items: ExhibitorInput[] = [];
  const errors: string[] = [];
  body.forEach((r, i) => {
    const get = (k: keyof ExhibitorInput) => (r[index[k]] ?? "").trim().slice(0, 300) || null;
    const company = get("company");
    if (!company) return errors.push(`Linha ${i + 2}: sem nome da empresa.`);
    const link = get("evidenceUrl");
    if (link && !httpUrl(link)) errors.push(`Linha ${i + 2}: link ignorado (use http ou https).`);
    items.push({ company, document: get("document"), domain: get("domain"), booth: get("booth"), role: get("role"), evidenceUrl: httpUrl(link) });
  });
  return { items, errors };
}

/** Ponto único para XLSX. Falta a dependência (ex.: exceljs); deve devolver as mesmas linhas do CSV. */
export function parseXlsx(): string[][] {
  throw new Error("XLSX ainda não é lido por aqui. No Excel, use Salvar como > CSV e envie o CSV.");
}
