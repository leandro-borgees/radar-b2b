/** Leads que procuraram a empresa e ainda não tiveram resposta, com o prazo de 15 minutos (SLA). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { firstResponses } from "@/modules/cadence/context";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { inboundSince, slaState } from "@/modules/scoring/sla";

export async function unansweredLeads(db: SupabaseClient, workspaceId: string, timeZone: string, now = new Date()) {
  const waiting = await waitingLeads(db, workspaceId, timeZone, now);
  return { waiting: waiting.length, overdue: waiting.filter((l) => l.overdue).length };
}

export async function waitingLeads(db: SupabaseClient, workspaceId: string, timeZone: string, now = new Date()) {
  const stages = await db.from("funnel_stages").select("id").eq("workspace_id", workspaceId).eq("kind", "open");
  if (stages.error) throw new Error(stages.error.message);
  const rows = await db.from("opportunities")
    .select("id,inbound_at,signal,signal_reason,dedupe_key,first_origin,created_at")
    .eq("workspace_id", workspaceId).is("first_response_at", null)
    .in("stage_id", (stages.data ?? []).map((s) => s.id))
    // ponytail: os 200 mais recentes bastam para o aviso; a Central comercial lista todos.
    .order("created_at", { ascending: false }).limit(200);
  if (rows.error) throw new Error(rows.error.message);
  const iso = (v: unknown) => new Date(v as string).toISOString();
  const inbound = (rows.data ?? []).flatMap((r) => {
    const since = inboundSince(r);
    return since ? [{ id: r.id as string, since: iso(since) }] : [];
  });
  const { calendar } = await loadEmailSettings(db, workspaceId);
  const answered = await firstResponses(db, workspaceId, inbound.map((l) => l.id));
  const waiting = inbound.filter((l) => !answered.has(l.id));
  return waiting.map((l) => ({ id: l.id, overdue: slaState(l.since, null, timeZone, now, calendar) === "overdue" }));
}
