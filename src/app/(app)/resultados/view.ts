import { brl } from "@/lib/format";
import { CHANNEL_LABEL } from "@/modules/crm/util";
import { DIMENSIONS, type Dimension } from "@/modules/learning/stats";
import { parsePeriod } from "@/modules/reports/data";

export const pct = (v: number) => `${Math.round(v * 100)}%`;
export const money = (v: number | null) => (v === null ? "não informado" : brl(v));
const SIGNAL: Record<string, string> = { observed_participation: "Participação observada", public_request: "Pedido público",
  confirmed_interest: "Interesse confirmado", quote_received: "Cotação recebida" };
export function label(dimension: Dimension, key: string, userId: string) {
  if (dimension === "origin") return CHANNEL_LABEL[key as keyof typeof CHANNEL_LABEL] ?? key;
  if (dimension === "signal") return SIGNAL[key] ?? key;
  if (dimension === "owner") return key === userId ? "Você" : `Usuário ${key.slice(0, 8)}`;
  if (dimension === "cohort") return key.split("-").reverse().join("/");
  return key;
}
/** Padrão: 12 meses de entrada até hoje. */
export function query(q: { dim?: string; de?: string; ate?: string }, tz: string) {
  const dimension = (q.dim && Object.hasOwn(DIMENSIONS, q.dim) ? q.dim : "origin") as Dimension;
  const { to } = parsePeriod({ ate: q.ate }, tz);
  const period = parsePeriod({ de: q.de ?? `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`, ate: to }, tz);
  return { dimension, ...period };
}
