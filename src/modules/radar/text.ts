const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ccedil: "ç",
  atilde: "ã", otilde: "õ", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", acirc: "â", ecirc: "ê", ocirc: "ô", agrave: "à" };

export const decodeEntities = (s: string) => s.replace(/&(#x?[\da-f]+|\w+);/gi, (all, e: string) => {
  if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? all;
  const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

/** Somente links http(s): impede "javascript:" e afins em hrefs exibidos. */
export function httpUrl(value: unknown, base?: string): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim(), base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch { return null; }
}

/** Aceita AAAA-MM-DD(...), AAAAMMDD(...) e DD/MM/AAAA. Datas impossíveis viram null. */
/** Timestamp ISO completo (data+hora+fuso), só para filtrar por janela de tempo — nunca aceita entrada livre. */
export function isoTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) ? value : null;
}

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const QUARTERS: Record<string, number> = { "1": 1, primeiro: 1, "2": 2, segundo: 2, "3": 3, terceiro: 3, "4": 4, quarto: 4 };

export type Approx = { occursOn: string; precision: "month" | "quarter"; label: string };
/**
 * Mês ou trimestre + ano citados em texto livre (evidência/descrição), quando a IA não devolveu uma
 * data exata: nunca inventa o dia — usa sempre o primeiro dia do período, marcado como aproximado,
 * para quem lê saber que não é uma data exata (pedido do dono, 03/01/2027).
 */
export function approxOccasionDate(text: string): Approx | null {
  const monthRe = new RegExp(`\\b(${MONTHS.join("|")})\\b(?:[^\\d]{0,20})?\\b(\\d{4})\\b`, "i");
  const m = monthRe.exec(text);
  if (m) {
    const month = MONTHS.indexOf(m[1].toLowerCase()) + 1;
    return { occursOn: `${m[2]}-${String(month).padStart(2, "0")}-01`, precision: "month", label: `${m[1]} de ${m[2]}` };
  }
  const quarterRe = /\b(1º|2º|3º|4º|primeiro|segundo|terceiro|quarto)\s+trimestre\b(?:[^\d]{0,20})?\b(\d{4})\b/i;
  const q = quarterRe.exec(text);
  if (q) {
    const n = QUARTERS[q[1].toLowerCase().replace("º", "")];
    return { occursOn: `${q[2]}-${String((n - 1) * 3 + 1).padStart(2, "0")}-01`, precision: "quarter", label: `${q[1]} trimestre de ${q[2]}` };
  }
  return null;
}

export function isoDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  const iso = /^(\d{4})-?(\d{2})-?(\d{2})(?!\d)/.exec(s);
  const [y, m, d] = br ? [br[3], br[2], br[1]] : iso ? [iso[1], iso[2], iso[3]] : [];
  if (!y) return null;
  const out = `${y}-${m!.padStart(2, "0")}-${d!.padStart(2, "0")}`;
  const parsed = new Date(out + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(out) ? out : null;
}
