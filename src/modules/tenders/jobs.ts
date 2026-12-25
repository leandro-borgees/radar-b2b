/** Varredura diária, só para operação que habilitou o agente "Compras públicas" (nasce desligado). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { MODALITIES, type Cursor } from "@/modules/signals/pncp";
import { scanTenders, START } from "./pncp";
import { alertClosing, loadTerms, refreshTender, saveTenders } from "./service";

export const TENDERS_KIND = "tenders.pncp";
const MAX_STEPS = 200;
export const tendersKey = (workspaceId: string, day: string, step: number) => `tenders:${workspaceId}:${day}:${step}`;

async function enabledWorkspaces(db: SupabaseClient) {
  const on = await db.from("agent_configs").select("workspace_id").eq("agent", "tenders").eq("enabled", true).limit(1000);
  if (on.error) throw new Error(on.error.message);
  const paused = await db.from("radar_settings").select("workspace_id").eq("automations_paused", true);
  if (paused.error) throw new Error(paused.error.message);
  const stop = new Set((paused.data ?? []).map((r) => r.workspace_id as string));
  return (on.data ?? []).map((r) => r.workspace_id as string).filter((id) => !stop.has(id));
}

export const jobs: ModuleJobs = {
  async schedule(db) {
    for (const workspaceId of await enabledWorkspaces(db)) {
      const day = today();
      await enqueue(db, { workspaceId, kind: TENDERS_KIND, payload: { day, step: 0 }, dedupeKey: tendersKey(workspaceId, day, 0) });
    }
  },
  handlers: {
    [TENDERS_KIND]: async (job, db) => {
      const ws = job.workspace_id;
      if (!ws) throw new Error("Job sem operação.");
      // Desligar ou pausar interrompe também a continuação já enfileirada.
      if (!(await enabledWorkspaces(db)).includes(ws)) return;
      const day = String(job.payload.day), step = Number(job.payload.step);
      const cursor = (job.payload.cursor as Cursor | undefined) ?? START;
      if (!MODALITIES[cursor.modality]) return;
      if (step === 0) {
        // Acompanhados: relê o detalhe (inclui revogação, que some da lista de abertas).
        const { data, error } = await db.from("public_tenders").select("id").eq("workspace_id", ws)
          .in("status", ["analyzing", "pursuing"]).order("updated_at").limit(10);
        if (error) throw new Error(error.message);
        for (const t of data ?? []) await refreshTender(db, ws, t.id as string).catch((e) => console.error("PNCP detalhe", t.id, e));
        await alertClosing(db, ws);
      }
      const scan = await scanTenders(cursor, { today: day, terms: await loadTerms(db, ws) });
      await saveTenders(db, ws, scan.found);
      if (!scan.next) return;
      if (step + 1 >= MAX_STEPS) throw new Error("PNCP: varredura interrompida pelo limite de passos.");
      await enqueue(db, {
        workspaceId: ws, kind: TENDERS_KIND, payload: { day, step: step + 1, cursor: scan.next },
        dedupeKey: tendersKey(ws, day, step + 1), runAt: new Date(Date.now() + 60_000),
      });
    },
  },
};
