/** SLA de inbound: 15 minutos em expediente, no fuso da operação, pulando fins de semana e feriados. */
import { isoToZoned, zonedToIso } from "@/modules/crm/util";

export const SLA_MINUTES = 15;
export const OPEN_HOUR = 9;
export const CLOSE_HOUR = 18;

/** workDays: 0 = domingo. holidays: "AAAA-MM-DD", somados aos feriados nacionais. */
export type Calendar = { startHour: number; endHour: number; workDays: number[]; holidays: string[]; minutes: number };
export const DEFAULT_CALENDAR: Calendar = { startHour: OPEN_HOUR, endHour: CLOSE_HOUR, workDays: [1, 2, 3, 4, 5], holidays: [], minutes: SLA_MINUTES };

const FIXED = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25"];
/** Sexta-feira Santa (Páscoa gregoriana menos 2 dias). Carnaval e Corpus Christi são facultativos: entram na lista da operação. */
function goodFriday(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day - 2)).toISOString().slice(0, 10);
}
/** day = "AAAA-MM-DD" no fuso da operação. */
export function isBusinessDay(day: string, calendar: Calendar = DEFAULT_CALENDAR) {
  return calendar.workDays.includes(new Date(`${day}T12:00:00Z`).getUTCDay())
    && !FIXED.includes(day.slice(5)) && day !== goodFriday(Number(day.slice(0, 4))) && !calendar.holidays.includes(day);
}

export function slaDueAt(inboundIso: string, timeZone: string, calendar: Calendar = DEFAULT_CALENDAR): string {
  const open = calendar.startHour * 60, close = calendar.endHour * 60;
  // Relógio local representado como UTC, só para fazer contas de calendário.
  const t = new Date(isoToZoned(inboundIso, timeZone) + ":00Z");
  let left = calendar.minutes;
  // Limite contra calendário sem nenhum dia útil.
  for (let i = 0; i < 800; i++) {
    const min = t.getUTCHours() * 60 + t.getUTCMinutes();
    if (!isBusinessDay(t.toISOString().slice(0, 10), calendar) || min >= close) { t.setUTCDate(t.getUTCDate() + 1); t.setUTCHours(calendar.startHour, 0, 0, 0); continue; }
    if (min < open) { t.setUTCHours(calendar.startHour, 0, 0, 0); continue; }
    if (left <= close - min) { t.setUTCMinutes(t.getUTCMinutes() + left); break; }
    left -= close - min;
    t.setUTCHours(calendar.endHour, 0, 0, 0);
  }
  return zonedToIso(t.toISOString().slice(0, 16), timeZone)!;
}

export type SlaState = "pending" | "overdue" | "met" | "late";
export function slaState(inboundIso: string, respondedIso: string | null, timeZone: string, now = new Date(), calendar?: Calendar): SlaState {
  const due = Date.parse(slaDueAt(inboundIso, timeZone, calendar));
  if (respondedIso) return Date.parse(respondedIso) <= due ? "met" : "late";
  return now.getTime() > due ? "overdue" : "pending";
}

const INBOUND_CHANNELS = ["site", "whatsapp", "google_ads", "instagram_ads", "meta_ads", "email", "phone", "marketplace"];
/** O CRM ainda não grava inbound_at em toda entrada: deduz pela origem. */
export function inboundSince(o: {
  inbound_at?: string | null; signal: string; signal_reason?: string | null; dedupe_key?: string | null;
  first_origin?: { channel?: string } | null; created_at: string;
}): string | null {
  if (o.inbound_at) return o.inbound_at;
  const is = o.signal === "quote_received" || /^(ad_lead:|quote:)/.test(o.dedupe_key ?? "")
    || /^(Lead de anúncio|Contato recebido)/.test(o.signal_reason ?? "")
    || (["confirmed_interest", "public_request"].includes(o.signal) && INBOUND_CHANNELS.includes(o.first_origin?.channel ?? ""));
  return is ? o.created_at : null;
}
