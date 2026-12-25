/** SLA de inbound: 15 minutos em expediente (segunda a sexta, 9h–18h; feriados não considerados). */
import { isoToZoned, zonedToIso } from "@/modules/crm/util";

export const SLA_MINUTES = 15;
export const OPEN_HOUR = 9;
export const CLOSE_HOUR = 18;

export function slaDueAt(inboundIso: string, timeZone: string, minutes = SLA_MINUTES): string {
  // Relógio local representado como UTC, só para fazer contas de calendário.
  const t = new Date(isoToZoned(inboundIso, timeZone) + ":00Z");
  let left = minutes;
  for (;;) {
    const day = t.getUTCDay(), min = t.getUTCHours() * 60 + t.getUTCMinutes();
    if (day === 0 || day === 6 || min >= CLOSE_HOUR * 60) { t.setUTCDate(t.getUTCDate() + 1); t.setUTCHours(OPEN_HOUR, 0, 0, 0); continue; }
    if (min < OPEN_HOUR * 60) { t.setUTCHours(OPEN_HOUR, 0, 0, 0); continue; }
    const room = CLOSE_HOUR * 60 - min;
    if (left <= room) { t.setUTCMinutes(t.getUTCMinutes() + left); break; }
    left -= room;
    t.setUTCHours(CLOSE_HOUR, 0, 0, 0);
  }
  return zonedToIso(t.toISOString().slice(0, 16), timeZone)!;
}

export type SlaState = "pending" | "overdue" | "met" | "late";
export function slaState(inboundIso: string, respondedIso: string | null, timeZone: string, now = new Date()): SlaState {
  const due = Date.parse(slaDueAt(inboundIso, timeZone));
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
