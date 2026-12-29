import { today } from "@/lib/format";
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { pausedWorkspaces } from "@/modules/maintenance/pause";
import { syncExternalCampaigns } from "./external";
import { importFromApi } from "./import";

export const jobs: ModuleJobs = {
  handlers: {
    "ads.import": async (job, db) => {
      if (!job.workspace_id) return;
      const now = new Date();
      await importFromApi(db, job.workspace_id, String(job.payload.connectionId),
        today("America/Sao_Paulo", new Date(now.getTime() - 7 * 86_400_000)), today("America/Sao_Paulo", now));
      // Espelho das campanhas de fora (só leitura): falha aqui não desfaz a importação.
      await syncExternalCampaigns(db, job.workspace_id, String(job.payload.connectionId))
        .catch((e) => console.error("campanhas externas", e instanceof Error ? e.message : e));
    },
  },
  schedule: async (db) => {
    const hour = new Date().toISOString().slice(0, 13);
    const paused = await pausedWorkspaces(db);
    const { data, error } = await db.from("connections").select("id, workspace_id")
      .in("provider", ["google_ads", "instagram_ads"]).eq("status", "connected");
    if (error) throw new Error(error.message);
    for (const c of data ?? []) {
      if (paused.has(c.workspace_id)) continue;
      await enqueue(db, {
        workspaceId: c.workspace_id, kind: "ads.import", payload: { connectionId: c.id },
        dedupeKey: `ads.import:${c.id}:${hour.slice(0, 10)}`,
      });
    }
  },
};
