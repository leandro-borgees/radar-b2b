import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { runPostChecks } from "@/modules/quality/post-execution";
import { removeOrphans } from "./orphans";
import { pausedWorkspaces } from "./pause";

export const CLEANUP_KIND = "maintenance.orphan_files";

/** A chave por dia (UTC) garante no máximo uma limpeza diária por operação. */
async function schedule(db: SupabaseClient) {
  const day = new Date().toISOString().slice(0, 10);
  const { data, error } = await db.from("workspaces").select("id").order("id").limit(1000);
  if (error) throw new Error(error.message);
  const paused = await pausedWorkspaces(db);
  for (const ws of data ?? []) {
    if (paused.has(ws.id)) continue;
    await enqueue(db, { workspaceId: ws.id, kind: CLEANUP_KIND, dedupeKey: `maintenance.orphans:${ws.id}:${day}` });
  }
}

export const jobs: ModuleJobs = {
  schedule,
  handlers: {
    [CLEANUP_KIND]: async (job, db) => {
      if (!job.workspace_id) return;
      // Conferência diária do que já saiu; falha dela não repete a limpeza.
      await runPostChecks(db, job.workspace_id).catch((e) => console.error("conferência pós-execução", (e as Error).message));
      const removed = await removeOrphans(db, job.workspace_id);
      if (!removed.length) return;
      const { error } = await db.from("audit_log").insert({
        workspace_id: job.workspace_id, actor_id: null, action: "orphan_files_removed", entity: "jobs",
        entity_id: job.id, detail: { quantidade: removed.length },
      });
      if (error) console.error("Falha ao auditar a limpeza", error.message);
    },
  },
};
