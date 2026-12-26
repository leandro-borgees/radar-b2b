import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { pausedWorkspaces } from "@/modules/maintenance/pause";
import { COLLECTABLE, runSource } from "./collect";

export const dailyKey = (sourceId: string, day: string) => `radar:${sourceId}:${day}`;

async function schedule(db: SupabaseClient) {
  const { data, error } = await db.from("event_sources").select("id, workspace_id, workspaces(timezone)")
    .eq("collection_allowed", true).in("kind", [...COLLECTABLE]).neq("health", "disabled")
    .or(`next_run_at.is.null,next_run_at.lte.${new Date().toISOString()}`).limit(500);
  if (error) throw new Error(error.message);
  const paused = await pausedWorkspaces(db);
  for (const source of data ?? []) {
    if (paused.has(source.workspace_id)) continue;
    const zone = (source.workspaces as unknown as { timezone: string }).timezone;
    await enqueue(db, { workspaceId: source.workspace_id, kind: "radar.collect",
      payload: { sourceId: source.id }, dedupeKey: dailyKey(source.id, today(zone)) });
  }
}

export const jobs: ModuleJobs = {
  schedule,
  handlers: {
    "radar.collect": async (job, db) => {
      if (!job.workspace_id) throw new Error("Job sem operação.");
      await runSource(db, job.workspace_id, String(job.payload.sourceId));
    },
  },
};
