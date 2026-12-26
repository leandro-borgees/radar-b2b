import { flag } from "@/lib/env";
import { today } from "@/lib/format";
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { stoppedWorkspaces } from "@/modules/maintenance/emergency";
import { pausedWorkspaces } from "@/modules/maintenance/pause";
import { syncExternalCampaigns } from "./external";
import { importFromApi } from "./import";
import { queueReconciliations } from "./reconcile-job";
import { reconcileAdChange } from "./reservation";
import { sendConversion } from "./send";

export const jobs: ModuleJobs = {
  handlers: {
    "ads.conversion": async (job, db) => {
      if (job.workspace_id) await sendConversion(db, job.workspace_id, String(job.payload.id));
    },
    // Só leitura na plataforma: confere o que houve com uma mudança sem resultado confirmado.
    "ads.reconcile": async (job, db) => {
      if (job.workspace_id) await reconcileAdChange(db, job.workspace_id, String(job.payload.id));
    },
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
    // Falha aqui (ex.: migração 0027 ausente) não pode parar as demais rotinas de anúncios.
    await queueReconciliations(db, paused).catch((e) => console.error("ads.reconcile", e instanceof Error ? e.message : e));
    if (flag("ALLOW_LIVE_CONVERSIONS")) {
      // Os que estão há mais tempo sem tentativa primeiro; no máximo uma por hora.
      let pending = db.from("conversion_events").select("id, workspace_id")
        .eq("status", "pending").is("payload->>attemptedAt", null);
      // Filtra no banco para a operação interrompida não ocupar o lote das outras.
      const held = new Set([...paused, ...(await stoppedWorkspaces(db, "ads"))]);
      if (held.size) pending = pending.not("workspace_id", "in", `(${[...held].join(",")})`);
      const { data, error } = await pending.order("sent_at", { ascending: true, nullsFirst: true }).limit(200);
      if (error) throw new Error(error.message);
      for (const e of data ?? []) {
        await enqueue(db, {
          workspaceId: e.workspace_id, kind: "ads.conversion", payload: { id: e.id }, dedupeKey: `ads.conv:${e.id}:${hour}`,
        });
      }
    }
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
