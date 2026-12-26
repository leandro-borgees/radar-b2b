import type { SupabaseClient } from "@supabase/supabase-js";

export type Job = {
  id: string; workspace_id: string | null; kind: string;
  payload: Record<string, unknown>; attempts: number; max_attempts: number;
};
export type JobHandler = (job: Job, db: SupabaseClient, hardDeadline?: number) => Promise<void>;
/** Enfileira trabalhos devidos. Deve ser idempotente via dedupe_key. */
export type Scheduler = (db: SupabaseClient) => Promise<void>;
export type ModuleJobs = { handlers: Record<string, JobHandler>; schedule?: Scheduler };

/** Exige cliente service_role. Repetir a mesma dedupeKey não cria outro job. */
export async function enqueue(
  db: SupabaseClient,
  job: { workspaceId: string; kind: string; payload?: Record<string, unknown>; dedupeKey?: string; runAt?: Date },
) {
  const { error } = await db.from("jobs").upsert(
    {
      workspace_id: job.workspaceId, kind: job.kind, payload: job.payload ?? {},
      dedupe_key: job.dedupeKey ?? null, run_at: (job.runAt ?? new Date()).toISOString(),
    },
    { onConflict: "dedupe_key", ignoreDuplicates: true },
  );
  if (error) throw new Error(error.message);
}

export const backoffSeconds = (attempts: number) => Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
