import { parseXlsx } from "@/lib/xlsx";
export const MAX_ROWS = 2000;
export const MAX_BYTES = 4 * 1024 * 1024;

/** CSV com aspas, quebras de linha no campo, BOM e separador ";", "," ou tab. */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, "");
  const head = s.split("\n", 1)[0].replace(/"[^"]*"/g, "");
  const sep = [";", ",", "\t"].reduce((a, b) => (head.split(b).length > head.split(a).length ? b : a));
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (quoted) throw new Error("CSV com aspas não fechadas.");
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

/** UTF-8; se inválido, Windows-1252 (padrão do Excel em português). */
export function decodeText(bytes: Uint8Array) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("windows-1252").decode(bytes); }
}

/** Único ponto de leitura de arquivos (CSV ou XLSX). */
export async function readSpreadsheet(fileName: string, bytes: Uint8Array): Promise<string[][]> {
  if (/\.xls$/i.test(fileName)) throw new Error("Formato .xls antigo não é aceito. Salve como .xlsx ou CSV.");
  if (/\.xlsx$/i.test(fileName)) return parseXlsx(bytes);
  return parseCsv(decodeText(bytes));
}
