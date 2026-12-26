/**
 * Reconsulta por idade do dado: relê a página de sinais futuros e de eventos do calendário para achar
 * página removida, alteração, adiamento ou cancelamento. Só marca para uma pessoa conferir.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllowed } from "@/modules/radar/collect";
import { addDays, daysBetween } from "@/modules/radar/deadline";
import { fold, normalizeName } from "@/modules/radar/match";
import { BlockedError } from "@/modules/radar/net";

export const REVERIFY_DAYS = 14;
export const MAX_FAILURES = 3;
const PER_RUN = 6;
const CALLED_OFF = /\b(cancelad[oa]|adiad[oa]|suspens[oa]|remarcad[oa])\b/;
export const ALERT = "ALERTA (conferir): ";

type Get = (url: string) => Promise<{ url: string; text: string }>;
type Entry = { at: string; by: string | null; action: string; note?: string; found?: boolean; failures?: number };
export type Page = { state: "ok"; found: boolean; calledOff: boolean } | { state: "removed" | "blocked" | "unavailable"; detail: string };

export const reverifyDays = (rules: Record<string, unknown>) => {
  const n = Number(rules.reverify_days);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : REVERIFY_DAYS;
};

/** O aviso de cancelamento só vale perto do nome: página de notícias fala de muita coisa. */
export async function readPage(url: string, name: string, get: Get = fetchAllowed): Promise<Page> {
  try {
    const text = fold((await get(url)).text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " "));
    const who = fold(normalizeName(name) || name);
    let calledOff = false;
    for (let at = text.indexOf(who); who && at >= 0 && !calledOff; at = text.indexOf(who, at + who.length))
      calledOff = CALLED_OFF.test(text.slice(Math.max(0, at - 200), at + who.length + 200));
    return { state: "ok", found: Boolean(who) && text.includes(who), calledOff };
  } catch (e) {
    const detail = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    if (/HTTP (404|410)\b/.test(detail)) return { state: "removed", detail };
    return { state: e instanceof BlockedError ? "blocked" : "unavailable", detail };
  }
}

export async function recheckSignals(db: SupabaseClient, workspaceId: string,
  o: { day: string; rules?: Record<string, unknown>; get?: Get; now?: Date }) {
  const now = o.now ?? new Date(), maxAge = reverifyDays(o.rules ?? {});
  type Row = { id: string; company_name: string; source_url: string | null; status: string; occurs_on: string | null;
    collected_at: string; history: Entry[] };
  const { data, error } = await db.from("signals").select("id,company_name,source_url,status,occurs_on,collected_at,history")
    .eq("workspace_id", workspaceId).in("status", ["new", "accepted"]).neq("source_name", "PNCP")
    .or(`occurs_on.is.null,occurs_on.gte.${o.day}`).order("collected_at").limit(500);
  if (error) throw new Error(error.message);
  const last = (s: Row) => [...s.history].reverse().find((h) => h.action === "checked");
  const age = (s: Row) => daysBetween((last(s)?.at ?? s.collected_at).slice(0, 10), o.day);
  // Aceito sem data não tem mais o que vigiar; quem tem data mais próxima vem primeiro.
  const due = (data as Row[]).filter((s) => s.source_url && (s.status === "new" || s.occurs_on)
    && (age(s) >= maxAge || Boolean(last(s)?.failures)) && last(s)?.at.slice(0, 10) !== o.day)
    .sort((a, b) => (a.occurs_on ?? "9999").localeCompare(b.occurs_on ?? "9999")).slice(0, PER_RUN);

  const stats = { checked: 0, flagged: 0, unavailable: 0 };
  for (const s of due) {
    const before = last(s);
    const page = await readPage(s.source_url!, s.company_name, o.get);
    stats.checked++;
    let alert: string | null = null, failures = 0, found = before?.found;
    if (page.state === "ok") {
      found = page.found;
      if (page.calledOff) alert = "Possível cancelamento ou adiamento na página da fonte.";
      else if (before?.found && !page.found) alert = "A página mudou: a empresa não aparece mais nela.";
    } else if (page.state === "removed") alert = "Página da fonte removida.";
    else if (page.state === "unavailable") {
      stats.unavailable++;
      failures = (before?.failures ?? 0) + 1;
      if (failures >= MAX_FAILURES) { alert = `Fonte indisponível em ${MAX_FAILURES} tentativas: ${page.detail}`; failures = 0; }
    }
    const at = now.toISOString();
    // Só a última conferência fica no histórico, para ele não crescer a cada ciclo.
    const history: Entry[] = [...s.history.filter((h) => h.action !== "checked"), { at, by: null, action: "checked",
      ...(found === undefined ? {} : { found }), ...(failures ? { failures } : {}),
      ...(page.state === "blocked" ? { note: page.detail } : {}) }];
    const patch: Record<string, unknown> = { history };
    if (alert) {
      stats.flagged++;
      history.push({ at, by: null, action: "needs_review", note: alert });
      // Aceito já virou oportunidade: fica o aviso no histórico, sem desfazer a decisão.
      if (s.status === "new") patch.status = "needs_review";
      patch.history = history.slice(-50);
    }
    const saved = await db.from("signals").update(patch).eq("workspace_id", workspaceId).eq("id", s.id).eq("status", s.status);
    if (saved.error) throw new Error(saved.error.message);
  }
  return stats;
}

/** Eventos com dia confirmado que ainda vão acontecer: cancelado ou removido volta a "estimado", com aviso na fonte. */
export async function recheckEvents(db: SupabaseClient, workspaceId: string,
  o: { day: string; rules?: Record<string, unknown>; get?: Get; now?: Date }) {
  const now = o.now ?? new Date();
  const cutoff = `${addDays(o.day, -reverifyDays(o.rules ?? {}))}T23:59:59Z`;
  const { data, error } = await db.from("calendar_events").select("id,name,source_name,source_url")
    .eq("workspace_id", workspaceId).eq("active", true).eq("date_status", "confirmed")
    .gte("starts_on", o.day).lte("starts_on", addDays(o.day, 180)).lte("verified_at", cutoff).order("starts_on").limit(PER_RUN);
  if (error) throw new Error(error.message);
  const stats = { checked: 0, flagged: 0 };
  for (const e of data) {
    if (!e.source_url) continue;
    const page = await readPage(e.source_url, e.name, o.get);
    stats.checked++;
    const alert = page.state === "removed" ? "página removida"
      : page.state === "ok" && page.calledOff ? "possível cancelamento ou adiamento" : null;
    // Indisponível ou bloqueada: a data de conferência fica antiga e é tentada de novo no próximo ciclo.
    if (!alert && page.state !== "ok") continue;
    if (alert) stats.flagged++;
    const patch = alert
      ? { date_status: "estimated", verified_at: now.toISOString(), source_name: `${ALERT}${alert}. ${e.source_name}`.slice(0, 120) }
      : { verified_at: now.toISOString() };
    const saved = await db.from("calendar_events").update(patch).eq("workspace_id", workspaceId).eq("id", e.id);
    if (saved.error) throw new Error(saved.error.message);
  }
  return stats;
}
