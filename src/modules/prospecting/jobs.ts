import type { SupabaseClient } from "@supabase/supabase-js";
import { hour, today } from "@/lib/format";
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { pausedWorkspaces } from "@/modules/maintenance/pause";
import { discoverDaily, type Target } from "./discover";

export const KIND = "prospecting.discover";
export const dailyKey = (workspaceId: string, day: string) => `prospect:${workspaceId}:${day}`;
const DAILY_CAP = 30;
const START_HOUR = 7;

async function schedule(db: SupabaseClient) {
  if (hour() < START_HOUR) return;
  const { data, error } = await db.from("prospect_targets").select("workspace_id").eq("active", true);
  if (error) throw new Error(error.message);
  const workspaceIds = new Set((data ?? []).map((r) => r.workspace_id as string));
  const paused = await pausedWorkspaces(db);
  for (const workspaceId of workspaceIds) {
    if (paused.has(workspaceId)) continue;
    await enqueue(db, { workspaceId, kind: KIND, dedupeKey: dailyKey(workspaceId, today()) });
  }
}

export const jobs: ModuleJobs = {
  schedule,
  handlers: {
    [KIND]: async (job, db) => {
      if (!job.workspace_id) throw new Error("Job sem operação.");
      const { data, error } = await db.from("prospect_targets")
        .select("id, cnae, uf, city, priority, weight, segment")
        .eq("workspace_id", job.workspace_id).eq("active", true)
        .order("last_run_at", { ascending: true, nullsFirst: true });
      if (error) throw new Error(error.message);
      const targets = (data ?? []) as Target[];
      const result = await discoverDaily(db, job.workspace_id, targets, DAILY_CAP);
      if (result.attempted.length) {
        const { error: updateError } = await db.from("prospect_targets")
          .update({ last_run_at: new Date().toISOString() }).in("id", result.attempted);
        if (updateError) throw new Error(updateError.message);
      }
    },
  },
};
