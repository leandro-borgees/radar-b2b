/**
 * Coleta diária do PNCP por operação. Cada job lê poucas páginas (bem abaixo dos 300s da função)
 * e enfileira a continuação um minuto depois, o que também respeita o limite de requisições.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { pausedWorkspaces } from "@/modules/maintenance/pause";
import { MODALITIES, scanPncp, START, type Cursor } from "./pncp";
import { saveSignals } from "./service";

export const PNCP_KIND = "signals.pncp";
/** Trava contra repetição sem fim; a varredura usa cerca de 20 passos. */
const MAX_STEPS = 200;

/** `run` distingue um reprocessamento pedido à mão da varredura diária. */
export const pncpKey = (workspaceId: string, day: string, step: number, run?: string) =>
  `pncp:${workspaceId}:${day}:${run ? `${run}:` : ""}${step}`;

/** Saúde da fonte PNCP em /sinais/fontes. Falha aqui não interrompe a coleta. */
async function mark(db: SupabaseClient, workspaceId: string, health: "ok" | "error", message: string | null) {
  try {
    await db.from("signal_sources").update({ health, last_error: message, last_run_at: new Date().toISOString() })
      .eq("workspace_id", workspaceId).eq("kind", "pncp");
  } catch (e) { console.error(e); }
}

async function schedule(db: SupabaseClient) {
  const { data, error } = await db.from("workspaces").select("id, timezone").order("id").limit(1000);
  if (error) throw new Error(error.message);
  // Quem cadastrou a fonte PNCP e a deixou desligada (ou sem permissão) não coleta.
  const sources = await db.from("signal_sources").select("workspace_id,enabled,collection_allowed").eq("kind", "pncp");
  if (sources.error) throw new Error(sources.error.message);
  const on = new Map<string, boolean>();
  for (const s of sources.data ?? []) on.set(s.workspace_id, on.get(s.workspace_id) || (s.enabled && s.collection_allowed));
  const paused = await pausedWorkspaces(db);
  for (const ws of data ?? []) {
    if (on.get(ws.id) === false || paused.has(ws.id)) continue;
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
      const run = job.payload.run ? String(job.payload.run) : undefined;
      let scan;
      try {
        scan = await scanPncp(cursor, { today: day });
        await saveSignals(db, job.workspace_id, scan.candidates);
      } catch (e) {
        await mark(db, job.workspace_id, "error", (e instanceof Error ? e.message : String(e)).slice(0, 500));
        throw e;
      }
      await mark(db, job.workspace_id, "ok", null);
      if (!scan.next) return;
      if (step + 1 >= MAX_STEPS) throw new Error("PNCP: varredura interrompida pelo limite de passos.");
      await enqueue(db, {
        workspaceId: job.workspace_id, kind: PNCP_KIND, payload: { day, step: step + 1, cursor: scan.next, ...(run ? { run } : {}) },
        dedupeKey: pncpKey(job.workspace_id, day, step + 1, run), runAt: new Date(Date.now() + 60_000),
      });
    },
  },
};
