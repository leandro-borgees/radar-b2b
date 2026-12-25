import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { today } from "@/lib/format";
import { recalculate } from "./service";

/**
 * Recálculo diário. O agendamento só vale para quem ligou o agente de Prospecção
 * (nada roda sozinho por padrão); o botão da central recalcula a qualquer momento.
 */
export const jobs: ModuleJobs = {
  handlers: {
    "scoring.recalculate": async (job, db) => { if (job.workspace_id) await recalculate(db, job.workspace_id); },
  },
  schedule: async (db) => {
    const on = await db.from("agent_configs").select("workspace_id").eq("agent", "prospecting").eq("enabled", true);
    if (on.error) throw new Error(on.error.message);
    const off = await db.from("radar_settings").select("workspace_id").eq("automations_paused", true);
    if (off.error) throw new Error(off.error.message);
    const paused = new Set((off.data ?? []).map((r) => r.workspace_id));
    for (const { workspace_id } of on.data ?? []) {
      if (!paused.has(workspace_id)) {
        await enqueue(db, { workspaceId: workspace_id, kind: "scoring.recalculate", dedupeKey: `score:${workspace_id}:${today()}` });
      }
    }
  },
};
