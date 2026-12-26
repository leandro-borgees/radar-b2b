import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { sendDue } from "./send";
import { advanceDue } from "./service";
import { parseSettings } from "./settings";

/** O avanço cria tarefas e rascunhos. O envio só existe onde a operação escolheu o modo automático. */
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
    "cadence.send": async (job, db) => {
      // Pausa geral e modo são conferidos dentro do envio.
      if (job.workspace_id) await sendDue(db, job.workspace_id);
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
    const settings = await db.from("radar_settings").select("workspace_id,channels").limit(1000);
    if (settings.error) throw new Error(settings.error.message);
    for (const s of settings.data ?? []) {
      if (parseSettings(s.channels).email.mode !== "auto") continue;
      await enqueue(db, { workspaceId: s.workspace_id as string, kind: "cadence.send", dedupeKey: `mail:${s.workspace_id}:${bucket}` });
    }
  },
};
