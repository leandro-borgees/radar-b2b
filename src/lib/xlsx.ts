import { readSheet } from "read-excel-file/node";

/** Primeira planilha como texto, no mesmo formato das linhas de um CSV. Datas saem como AAAA-MM-DD. */
export async function parseXlsx(bytes: Uint8Array): Promise<string[][]> {
  let rows;
  try {
    rows = await readSheet(Buffer.from(bytes));
  } catch {
    throw new Error("Não foi possível ler a planilha. Envie um arquivo .xlsx ou CSV.");
  }
  return rows
    .map((r) => r.map((c) => c === null || c === undefined ? "" : c instanceof Date ? c.toISOString().slice(0, 10) : String(c).trim()))
    .filter((r) => r.some(Boolean));
}
