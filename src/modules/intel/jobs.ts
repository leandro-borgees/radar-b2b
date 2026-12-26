/** Coleta das fontes ligadas e manutenção diária dos sinais (só banco). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { refreshSignals } from "@/modules/signals/service";
import { runSignalSource } from "./collect";
import { recheckEvents, recheckSignals } from "./recheck";

export const COLLECT_KIND = "intel.collect";
export const REFRESH_KIND = "intel.refresh";

export async function schedule(db: SupabaseClient, now = new Date()) {
  const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message); };
  const paused = await db.from("radar_settings").select("workspace_id").eq("automations_paused", true);
  fail(paused.error);
  const off = new Set((paused.data ?? []).map((r) => r.workspace_id as string));

  // Fontes nascem desligadas: só entram as que alguém permitiu E ligou.
  const sources = await db.from("signal_sources").select("id,workspace_id,frequency_hours")
    .eq("enabled", true).eq("collection_allowed", true).in("kind", ["rss", "page"]).neq("health", "disabled")
    .or(`next_run_at.is.null,next_run_at.lte.${now.toISOString()}`).limit(200);
  fail(sources.error);
  for (const s of sources.data ?? []) {
    if (off.has(s.workspace_id)) continue;
    await enqueue(db, { workspaceId: s.workspace_id, kind: COLLECT_KIND, payload: { sourceId: s.id },
      dedupeKey: `intel:src:${s.id}:${Math.floor(now.getTime() / (s.frequency_hours * 3_600_000))}` });
  }

  const list = await db.from("workspaces").select("id,timezone").order("id").limit(1000);
  fail(list.error);
  for (const ws of list.data ?? []) {
    if (off.has(ws.id)) continue;
    await enqueue(db, { workspaceId: ws.id, kind: REFRESH_KIND, dedupeKey: `intel:refresh:${ws.id}:${today(ws.timezone, now)}` });
  }
}

export const jobs: ModuleJobs = {
  schedule: (db) => schedule(db),
  handlers: {
    [COLLECT_KIND]: async (job, db) => {
      if (!job.workspace_id) throw new Error("Job sem operação.");
      await runSignalSource(db, job.workspace_id, String(job.payload.sourceId));
    },
    [REFRESH_KIND]: async (job, db) => {
      if (!job.workspace_id) throw new Error("Job sem operação.");
      await refreshSignals(db, job.workspace_id);
      const ws = await db.from("workspaces").select("timezone,commercial_rules").eq("id", job.workspace_id).single();
      if (ws.error) throw new Error(ws.error.message);
      const o = { day: today(ws.data.timezone), rules: ws.data.commercial_rules as Record<string, unknown> };
      await recheckSignals(db, job.workspace_id, o);
      await recheckEvents(db, job.workspace_id, o);
    },
  },
};
