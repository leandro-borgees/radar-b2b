import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { advanceDue } from "./service";

/** Só há o que fazer onde alguém inscreveu uma oportunidade. Cria tarefas e rascunhos; nunca envia. */
export const jobs: ModuleJobs = {
  handlers: {
    "cadence.advance": async (job, db) => {
      if (!job.workspace_id) return;
      const paused = await db.from("radar_settings").select("automations_paused").eq("workspace_id", job.workspace_id).maybeSingle();
      if (paused.error) throw new Error(paused.error.message);
      if (paused.data?.automations_paused) return;
      const r = await advanceDue(db, job.workspace_id);
      if (r.failed) throw new Error(`${r.failed} passo(s) falharam`);
    },
  },
  schedule: async (db) => {
    const due = await db.from("cadence_enrollments").select("workspace_id").eq("status", "active")
      .lte("next_at", new Date().toISOString()).limit(1000);
    if (due.error) throw new Error(due.error.message);
    const bucket = Math.floor(Date.now() / 900_000);
    for (const ws of new Set((due.data ?? []).map((r) => r.workspace_id as string))) {
      await enqueue(db, { workspaceId: ws, kind: "cadence.advance", dedupeKey: `cad:${ws}:${bucket}` });
    }
  },
};
