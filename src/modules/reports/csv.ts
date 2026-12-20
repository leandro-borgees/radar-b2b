/** Célula segura para planilhas: neutraliza fórmulas e escapa separadores. */
export function csvCell(value: unknown): string {
  if (typeof value === "number") return String(value).replace(".", ",");
  let s = String(value ?? "");
  if (/^\s*[=+\-@]|^[\t\r\n]/.test(s)) s = "'" + s;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** Separador ";" e BOM para abrir direto no Excel em português. */
export const toCsv = (rows: unknown[][]) => "\uFEFF" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n") + "\r\n";
