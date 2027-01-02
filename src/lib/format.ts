export const brl = (cents: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);

/** "1.234,56" ou "1234.56" -> 123456. Retorna null se inválido. */
export function toCents(input: string): number | null {
  const s = input.trim().replace(/^R\$\s*/, "");
  if (!s) return null;
  const normalized = s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}

export const date = (d: string | null | undefined, timeZone = "America/Sao_Paulo") =>
  !d ? "—" : d.length === 10
    ? d.split("-").reverse().join("/")
    : new Intl.DateTimeFormat("pt-BR", { timeZone, dateStyle: "short", timeStyle: "short" }).format(new Date(d));

/** Data de hoje (AAAA-MM-DD) no fuso da operação. */
export const today = (timeZone = "America/Sao_Paulo", now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);

/** Hora atual (0-23) no fuso da operação. */
export const hour = (timeZone = "America/Sao_Paulo", now = new Date()) =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hour12: false }).format(now)) % 24;

/** Telefone brasileiro em E.164 sem "+": 5511999998888. */
export function phoneE164(input: string): string | null {
  let d = input.replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = "55" + d;
  return /^\d{12,15}$/.test(d) ? d : null;
}
