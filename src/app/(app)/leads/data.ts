/** Carrega os leads (oportunidades em etapas abertas ou perdidas) para a tela "Leads novos". Consultas separadas. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { canApproach, fairProximity, hasContact, humanSegment, leadState, type LeadState, type Proximity } from "@/modules/leads/lead";

type Workspace = { id: string; timezone: string };
type Query = ReturnType<ReturnType<SupabaseClient["from"]>["select"]>;

export type LeadRow = {
  id: string; companyId: string | null; companyName: string; city: string | null; uf: string | null;
  sizeBand: string | null; segment: string; createdAt: string;
  state: LeadState; hasContact: boolean; canApproach: boolean;
  score: number | null; scoreClass: "A" | "B" | "C" | null; scoreCoverage: number | null;
  scoreLines: { label: string; points: number | null; reason: string }[];
  eventId: string | null; eventName: string | null; eventStartsOn: string | null; proximity: Proximity;
  originChannel: string | null; signal: string;
};

const OPP_COLS = "id,company_id,event_id,contact_id,stage_id,created_at,first_response_at,first_origin,signal,"
  + "score,score_class,score_coverage,score_detail";
type OppRow = {
  id: string; company_id: string | null; event_id: string | null; contact_id: string | null; stage_id: string;
  created_at: string; first_response_at: string | null; first_origin: { channel?: string } | null; signal: string;
  score: number | null; score_class: "A" | "B" | "C" | null; score_coverage: number | null;
  score_detail: { lines?: { label: string; points: number | null; reason: string }[] } | null;
};

function reader(db: SupabaseClient, ws: string) {
  const inIds = async <T>(table: string, cols: string, column: string, ids: string[], apply: (q: Query) => Query = (q) => q) => {
    const out: T[] = [];
    for (const part of chunks([...new Set(ids)])) {
      out.push(...await fetchAll<T>((a, b) =>
        apply(db.from(table).select(cols).eq("workspace_id", ws).in(column, part) as unknown as Query).order("id").range(a, b)));
    }
    return out;
  };
  return { inIds };
}

export async function loadLeads(db: SupabaseClient, workspace: Workspace, now = new Date()) {
  const { inIds } = reader(db, workspace.id);
  const stages = await fetchAll<{ id: string; kind: string }>((a, b) =>
    db.from("funnel_stages").select("id,kind").eq("workspace_id", workspace.id).order("id").range(a, b));
  const open = new Set(stages.filter((s) => s.kind === "open").map((s) => s.id));
  const lost = new Set(stages.filter((s) => s.kind === "lost").map((s) => s.id));

  const all = await fetchAll<OppRow>((a, b) =>
    db.from("opportunities").select(OPP_COLS).eq("workspace_id", workspace.id).order("created_at", { ascending: false }).range(a, b));
  const rows = all.filter((r) => open.has(r.stage_id) || lost.has(r.stage_id));
  const ids = rows.map((r) => r.id);
  const companyIds = rows.flatMap((r) => r.company_id ?? []);
  const eventIds = rows.flatMap((r) => r.event_id ?? []);

  const [companies, byCompanyContacts, directContacts, events, outreach, manualActivities] = await Promise.all([
    inIds<{ id: string; name: string; city: string | null; state: string | null; size_band: string | null; segment: string | null; prospect_segment: string | null; cnae: string | null }>(
      "companies", "id,name,city,state,size_band,segment,prospect_segment,cnae", "id", companyIds),
    inIds<{ company_id: string; email: string | null; phone: string | null; status: string | null; whatsapp_permission: string | null }>(
      "contacts", "company_id,email,phone,status,whatsapp_permission", "company_id", companyIds),
    inIds<{ id: string; email: string | null; phone: string | null; status: string | null; whatsapp_permission: string | null }>(
      "contacts", "id,email,phone,status,whatsapp_permission", "id", rows.flatMap((r) => r.contact_id ?? [])),
    inIds<{ id: string; name: string; starts_on: string | null }>("events", "id,name,starts_on", "id", eventIds),
    inIds<{ opportunity_id: string }>("outreach_messages", "opportunity_id", "opportunity_id", ids, (q) => q.eq("direction", "out")),
    inIds<{ opportunity_id: string }>("activities", "opportunity_id", "opportunity_id", ids, (q) => q.eq("kind", "contact_manual")),
  ]);
  const approachedIds = new Set([...outreach.map((o) => o.opportunity_id), ...manualActivities.map((a) => a.opportunity_id)]);
  const companyById = new Map(companies.map((c) => [c.id, c]));
  const eventById = new Map(events.map((e) => [e.id, e]));

  const leads: LeadRow[] = rows.map((r) => {
    const company = r.company_id ? companyById.get(r.company_id) : undefined;
    const contacts = [
      ...(r.contact_id ? directContacts.filter((c) => c.id === r.contact_id) : []),
      ...(r.company_id ? byCompanyContacts.filter((c) => c.company_id === r.company_id) : []),
    ];
    const event = r.event_id ? eventById.get(r.event_id) : undefined;
    const state = leadState({
      stageKind: lost.has(r.stage_id) ? "lost" : "open",
      firstResponseAt: r.first_response_at, approached: approachedIds.has(r.id),
    });
    return {
      id: r.id, companyId: r.company_id, companyName: company?.name ?? "Sem empresa vinculada",
      city: company?.city ?? null, uf: company?.state ?? null, sizeBand: company?.size_band ?? null,
      segment: company ? humanSegment(company) : "Ramo não informado", createdAt: r.created_at,
      state, hasContact: hasContact(contacts), canApproach: canApproach(contacts),
      score: r.score, scoreClass: r.score_class, scoreCoverage: r.score_coverage,
      scoreLines: (r.score_detail?.lines ?? []).filter((l) => l.points !== null).sort((a, b) => (b.points ?? 0) - (a.points ?? 0)),
      eventId: r.event_id, eventName: event?.name ?? null, eventStartsOn: event?.starts_on ?? null,
      proximity: fairProximity(event?.starts_on ?? null, now),
      originChannel: r.first_origin?.channel ?? null, signal: r.signal,
    };
  });
  return { leads, events };
}
