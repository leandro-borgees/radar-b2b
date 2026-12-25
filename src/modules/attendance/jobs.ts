import type { SupabaseClient } from "@supabase/supabase-js";
import type { ModuleJobs } from "@/lib/jobs";
import { createTask } from "@/modules/agents/runtime";
import { chunks } from "@/modules/reports/fetch";

/** Só leads recentes: ligar o agente não dispara o processamento do histórico. */
const WINDOW_MS = 3 * 86400_000;
const PER_TICK = 10;

export async function enqueueNewLeads(db: SupabaseClient, now = new Date()) {
  const on = await db.from("agent_configs").select("workspace_id").eq("agent", "attendance").eq("enabled", true);
  if (on.error) throw new Error(on.error.message);
  const off = await db.from("radar_settings").select("workspace_id").eq("automations_paused", true);
  if (off.error) throw new Error(off.error.message);
  const paused = new Set((off.data ?? []).map((r) => r.workspace_id));
  for (const { workspace_id } of on.data ?? []) {
    if (paused.has(workspace_id)) continue;
    const leads = await db.from("opportunities").select("id").eq("workspace_id", workspace_id)
      .gte("inbound_at", new Date(now.getTime() - WINDOW_MS).toISOString()).order("inbound_at", { ascending: false }).limit(200);
    if (leads.error) throw new Error(leads.error.message);
    const ids = (leads.data ?? []).map((l) => l.id as string);
    if (!ids.length) continue;
    const skip = new Set<string>();
    for (const part of chunks(ids, 100)) {
      const done = await db.from("lead_qualifications").select("opportunity_id").eq("workspace_id", workspace_id).in("opportunity_id", part);
      if (done.error) throw new Error(done.error.message);
      const tried = await db.from("agent_tasks").select("dedupe_key").eq("workspace_id", workspace_id).in("dedupe_key", part.map((id) => `qualify:${id}`));
      if (tried.error) throw new Error(tried.error.message);
      for (const r of done.data ?? []) skip.add(r.opportunity_id as string);
      for (const r of tried.data ?? []) skip.add(String(r.dedupe_key).slice(8));
    }
    for (const id of ids.filter((i) => !skip.has(i)).slice(0, PER_TICK)) {
      await createTask(db, workspace_id, {
        agent: "attendance", kind: "attendance.qualify", title: "Qualificar lead novo", input: { opportunityId: id }, dedupeKey: `qualify:${id}`,
      });
    }
  }
}

export const jobs: ModuleJobs = { handlers: {}, schedule: (db) => enqueueNewLeads(db) };
