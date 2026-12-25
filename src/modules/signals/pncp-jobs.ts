/**
 * Coleta diária do PNCP por operação. Cada job lê poucas páginas (bem abaixo dos 300s da função)
 * e enfileira a continuação um minuto depois, o que também respeita o limite de requisições.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { MODALITIES, scanPncp, START, type Cursor } from "./pncp";
import { saveSignals } from "./service";

export const PNCP_KIND = "signals.pncp";
/** Trava contra repetição sem fim; a varredura usa cerca de 20 passos. */
const MAX_STEPS = 200;

export const pncpKey = (workspaceId: string, day: string, step: number) => `pncp:${workspaceId}:${day}:${step}`;

async function schedule(db: SupabaseClient) {
  const { data, error } = await db.from("workspaces").select("id, timezone").order("id").limit(1000);
  if (error) throw new Error(error.message);
  for (const ws of data ?? []) {
    const day = today(ws.timezone);
    await enqueue(db, { workspaceId: ws.id, kind: PNCP_KIND, payload: { day, step: 0 }, dedupeKey: pncpKey(ws.id, day, 0) });
  }
}

export const jobs: ModuleJobs = {
  schedule,
  handlers: {
    [PNCP_KIND]: async (job, db) => {
      if (!job.workspace_id) throw new Error("Job sem operação.");
      const day = String(job.payload.day);
      const step = Number(job.payload.step);
      const cursor = (job.payload.cursor as Cursor | undefined) ?? START;
      if (!MODALITIES[cursor.modality]) return;
      const scan = await scanPncp(cursor, { today: day });
      await saveSignals(db, job.workspace_id, scan.candidates);
      if (!scan.next) return;
      if (step + 1 >= MAX_STEPS) throw new Error("PNCP: varredura interrompida pelo limite de passos.");
      await enqueue(db, {
        workspaceId: job.workspace_id, kind: PNCP_KIND, payload: { day, step: step + 1, cursor: scan.next },
        dedupeKey: pncpKey(job.workspace_id, day, step + 1), runAt: new Date(Date.now() + 60_000),
      });
    },
  },
};
