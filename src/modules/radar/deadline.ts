/** Data limite de abordagem em dias corridos. Funções puras. */
export const DEFAULT_DAYS = { quote_days: 2, art_days: 3, supply_days: 7, personalization_days: 5, shipping_days: 5, buffer_days: 2 };
export const STALE_DAYS = 30;

const day = 86_400_000;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / day);
export const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * day).toISOString().slice(0, 10);

export function leadDays(rules: Record<string, unknown> | null | undefined) {
  let total = 0;
  const assumed: string[] = [];
  for (const [key, fallback] of Object.entries(DEFAULT_DAYS)) {
    const v = rules?.[key];
    if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 365) total += v;
    else { total += fallback; assumed.push(key); }
  }
  return { total, assumed };
}

export function approachBy(input: { desiredDelivery?: string | null; eventStart?: string | null; rules?: Record<string, unknown> | null }) {
  const target = input.desiredDelivery || input.eventStart || null;
  const { total, assumed } = leadDays(input.rules);
  if (!target || Number.isNaN(Date.parse(target))) return { date: null, basis: null, leadDays: total, assumed };
  return { date: addDays(target.slice(0, 10), -total), basis: input.desiredDelivery ? "entrega" as const : "evento" as const, leadDays: total, assumed };
}

export function adequacy(by: string | null, today: string) {
  if (!by) return { label: "Sem data: completar evento ou entrega", tone: "warn" as const };
  const left = daysBetween(today, by);
  if (left < 0) return { label: `Fora do prazo padrão há ${-left} dia(s): confirmar viabilidade`, tone: "bad" as const };
  if (left <= 7) return { label: `Apertado: ${left} dia(s)`, tone: "warn" as const };
  return { label: `Confortável: ${left} dias`, tone: "good" as const };
}

export const isStale = (verifiedAt: string | null | undefined, now = new Date()) =>
  !verifiedAt || now.getTime() - Date.parse(verifiedAt) > STALE_DAYS * day;
