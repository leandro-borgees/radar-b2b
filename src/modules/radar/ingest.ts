/** Persistência do radar. Idempotente: reprocessar não duplica. workspaceId sempre resolvido no servidor. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { createOpportunity, upsertCompany } from "@/modules/crm/service";
import { approachBy } from "./deadline";
import { eventKeys, fold, matchCompany, normalizeDocument, normalizeDomain, normalizeName, type Candidate } from "./match";
import type { Collected, EventInput, ExhibitorInput } from "./parsers";
import { httpUrl } from "./text";

export type Scope = {
  db: SupabaseClient; workspaceId: string; timezone: string; rules: Record<string, unknown>;
  sourceId?: string | null; ownerId?: string | null;
};
export const emptyStats = () => ({ events: 0, date_changes: 0, exhibitors: 0, companies_new: 0, participations_new: 0,
  opportunities_new: 0, reviews: 0, blocked: 0, errors: 0, first_error: "" });
export type Stats = ReturnType<typeof emptyStats>;

export type EventRow = {
  id: string; name: string; edition: string; starts_on: string | null; ends_on: string | null; url: string | null;
  list_status: string;
};
const EVENT_COLS = "id,name,edition,starts_on,ends_on,url,list_status";

function check<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

export async function upsertEvent(s: Scope, e: EventInput, stats: Stats = emptyStats()): Promise<EventRow> {
  const { seriesKey, edition } = eventKeys(e);
  const series = () => s.db.from("events").select(EVENT_COLS).eq("workspace_id", s.workspaceId).eq("series_key", seriesKey);
  let current = check(await series().eq("edition", edition).maybeSingle()) as EventRow | null;
  // Um evento visto antes sem data adota a edição quando ela aparece (e vice-versa pelo mesmo link).
  if (!current && edition !== "sem-data") current = check(await series().eq("edition", "sem-data").maybeSingle()) as EventRow | null;
  if (!current && edition === "sem-data" && e.url)
    current = (check(await series().eq("url", e.url).limit(1)) as EventRow[])[0] ?? null;

  const fields = Object.fromEntries(Object.entries({
    name: e.name, organizer: e.organizer, city: e.city, state: e.state, segment: e.segment,
    starts_on: e.startsOn, ends_on: e.endsOn, url: httpUrl(e.url), published_at: e.publishedAt,
  }).filter(([, v]) => v));
  const now = new Date().toISOString();
  stats.events++;
  if (!current) {
    const r = await s.db.from("events").insert({ ...fields, name: e.name, workspace_id: s.workspaceId,
      source_id: s.sourceId ?? null, series_key: seriesKey, edition, verified_at: now }).select(EVENT_COLS).single();
    if (r.error?.code === "23505") return check(await series().eq("edition", edition).single()) as EventRow;
    return check(r) as EventRow;
  }
  const dateChanged = Boolean(e.startsOn && e.startsOn !== current.starts_on);
  const moved = dateChanged && current.starts_on !== null;
  if (moved) stats.date_changes++;
  const row = check(await s.db.from("events").update({ ...fields, verified_at: now,
    ...(current.edition === "sem-data" && edition !== "sem-data" ? { edition } : {}),
    ...(moved ? { date_changed_at: now } : {}),
  }).eq("workspace_id", s.workspaceId).eq("id", current.id).select(EVENT_COLS).single()) as EventRow;
  if (dateChanged) await recalcDeadlines(s, row);
  return row;
}

export async function recalcDeadlines(s: Scope, event: { id: string; starts_on: string | null }) {
  const list = check(await s.db.from("opportunities").select("id,desired_delivery")
    .eq("workspace_id", s.workspaceId).eq("event_id", event.id)) as { id: string; desired_delivery: string | null }[];
  for (const o of list) {
    const { date } = approachBy({ desiredDelivery: o.desired_delivery, eventStart: event.starts_on, rules: s.rules });
    check(await s.db.from("opportunities").update({ approach_by: date }).eq("workspace_id", s.workspaceId).eq("id", o.id));
  }
}

export async function loadCandidates(s: Scope): Promise<Candidate[]> {
  const all: Candidate[] = [];
  for (let from = 0; ; from += 1000) {
    const page = check(await s.db.from("companies").select("id,name,document,domain,aliases")
      .eq("workspace_id", s.workspaceId).order("id").range(from, from + 999)) as Candidate[];
    all.push(...page);
    if (page.length < 1000) return all;
  }
}

const ROLES = ["expositor", "organizador", "agencia", "patrocinador", "outro"];
export const toRole = (v?: string | null) => (!v ? "expositor" : ROLES.includes(fold(v)) ? fold(v) : "outro");

/** Registra participação e oportunidade para uma empresa já identificada. */
export async function addParticipation(s: Scope, event: EventRow, companyId: string, companyName: string, x: ExhibitorInput, stats: Stats) {
  const evidence = httpUrl(x.evidenceUrl) ?? event.url;
  const booth = x.booth?.trim() || null;
  const role = toRole(x.role);
  const now = new Date().toISOString();
  const find = async () => check(await s.db.from("participations").select("id,role,booth,evidence_url,history")
    .eq("workspace_id", s.workspaceId).eq("event_id", event.id).eq("company_id", companyId).maybeSingle()) as
    { id: string; role: string; booth: string | null; evidence_url: string | null; history: unknown[] } | null;
  let current = await find();
  if (!current) {
    const r = await s.db.from("participations").insert({ workspace_id: s.workspaceId, event_id: event.id,
      company_id: companyId, role, booth, evidence_url: evidence });
    if (r.error?.code === "23505") current = await find();
    else { check(r); stats.participations_new++; }
  }
  if (current) {
    const next = { role: x.role ? role : current.role, booth: booth ?? current.booth, evidence_url: evidence ?? current.evidence_url };
    const changed = next.role !== current.role || next.booth !== current.booth || next.evidence_url !== current.evidence_url;
    check(await s.db.from("participations").update({ ...next, verified_at: now,
      ...(changed ? { history: [...current.history, { at: now, role: current.role, booth: current.booth, evidence_url: current.evidence_url }].slice(-50) } : {}),
    }).eq("workspace_id", s.workspaceId).eq("id", current.id));
  }
  const end = event.ends_on ?? event.starts_on;
  if (end && end < today(s.timezone)) return null;
  return saveOpportunity(s, event, companyId, companyName, evidence, stats);
}

export async function saveOpportunity(s: Scope, event: EventRow, companyId: string, companyName: string, evidence: string | null, stats: Stats) {
  const result = await createOpportunity(s.db, s.workspaceId, {
    title: `${companyName} — ${event.name}`.slice(0, 200), companyId, eventId: event.id,
    signal: "observed_participation", signalQuality: evidence ? "medium" : "low",
    signalReason: evidence ? `Participação observada em ${event.name}. Evidência: ${evidence}` : `Participação informada em ${event.name}, sem link de evidência.`,
    origin: { channel: "event" }, dedupeKey: `radar:${companyId}:${event.id}`,
    approachBy: approachBy({ eventStart: event.starts_on, rules: s.rules }).date,
  });
  if (result.blocked) { stats.blocked++; return result; }
  if (result.created) {
    stats.opportunities_new++;
    check(await s.db.from("opportunities").update({ next_action: "Pesquisar o contato e preparar a abordagem", owner_id: s.ownerId ?? null })
      .eq("workspace_id", s.workspaceId).eq("id", result.id));
  }
  return result;
}

async function ingestExhibitor(s: Scope, event: EventRow, x: ExhibitorInput, candidates: Candidate[], stats: Stats) {
  const document = normalizeDocument(x.document), domain = normalizeDomain(x.domain);
  const key = `${event.id}:${normalizeName(x.company)}:${document ?? ""}:${domain ?? ""}`;
  const review = check(await s.db.from("match_reviews").select("status,incoming")
    .eq("workspace_id", s.workspaceId).eq("dedupe_key", key).maybeSingle()) as
    { status: string; incoming: { resolved_company_id?: string } } | null;
  if (review?.status === "pending") return void stats.reviews++;
  const resolved = candidates.find((c) => c.id === review?.incoming.resolved_company_id);
  const match = resolved ? { kind: "match" as const, id: resolved.id } : matchCompany({ ...x, document, domain }, candidates);
  if (match.kind === "review") {
    check(await s.db.from("match_reviews").upsert({ workspace_id: s.workspaceId, event_id: event.id,
      candidate_id: match.candidateId, incoming: { ...x, source_id: s.sourceId ?? null }, dedupe_key: key },
      { onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true }));
    return void stats.reviews++;
  }
  let id: string, name = x.company.trim();
  if (match.kind === "match") {
    id = match.id;
    name = candidates.find((c) => c.id === id)!.name;
  } else {
    const company = await upsertCompany(s.db, s.workspaceId, { name, document, domain });
    id = company.id;
    if (company.created) { stats.companies_new++; candidates.push({ id, name, document, domain, aliases: [] }); }
  }
  await addParticipation(s, event, id, name, x, stats);
}

export async function ingestExhibitors(s: Scope, event: EventRow, list: ExhibitorInput[], stats: Stats, officialList = false) {
  if (!list.length) return stats;
  const candidates = await loadCandidates(s);
  for (const x of list) {
    stats.exhibitors++;
    try { await ingestExhibitor(s, event, x, candidates, stats); }
    catch (e) { stats.errors++; stats.first_error ||= (e instanceof Error ? e.message : String(e)).slice(0, 200); }
  }
  // Um link avulso não prova lista oficial; lista vazia nunca rebaixa nem apaga participações.
  if (officialList) check(await s.db.from("events").update({ list_status: "published", verified_at: new Date().toISOString() })
    .eq("workspace_id", s.workspaceId).eq("id", event.id));
  return stats;
}

export async function ingest(s: Scope, data: Collected, target?: EventInput, officialList = false): Promise<Stats> {
  const stats = emptyStats();
  for (const e of data.events) {
    try { await upsertEvent(s, e, stats); }
    catch (err) { stats.errors++; stats.first_error ||= (err instanceof Error ? err.message : String(err)).slice(0, 200); }
  }
  if (data.exhibitors.length) {
    if (!target?.name) throw new Error("Informe na fonte o evento ao qual a lista pertence.");
    await ingestExhibitors(s, await upsertEvent(s, target, stats), data.exhibitors, stats, officialList);
  }
  return stats;
}
