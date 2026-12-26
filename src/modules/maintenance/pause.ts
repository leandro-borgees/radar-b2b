/**
 * Interrupção geral (`radar_settings.automations_paused`) aplicada aos jobs automáticos.
 * O que uma pessoa pediu (mensagem agendada, busca de contatos, imagem, coleta manual ou
 * reprocessada) continua. Agentes de IA já são barrados pelo próprio runtime.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Job } from "@/lib/jobs";

export async function pausedWorkspaces(db: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await db.from("radar_settings").select("workspace_id").eq("automations_paused", true);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((r) => r.workspace_id as string));
}

const AUTOMATIC = new Set([
  "whatsapp_sequence_step", "ads.conversion", "ads.import", "signals.pncp", "radar.collect",
  "intel.collect", "intel.refresh", "scoring.recalculate", "maintenance.orphan_files",
]);

/** `manual` marca reprocessamento pedido na tela; `run`, a varredura do PNCP pedida à mão. */
export const isAutomatic = (job: Pick<Job, "kind" | "payload">) =>
  AUTOMATIC.has(job.kind) && !job.payload?.manual && !job.payload?.run;

/**
 * Adia (sem gastar tentativa) o job automático de uma operação interrompida: nada se perde e
 * ele volta a rodar depois da liberação. Devolve true quando adiou.
 */
export async function holdIfPaused(db: SupabaseClient, job: Job, now = new Date()): Promise<boolean> {
  if (!job.workspace_id || !isAutomatic(job)) return false;
  const { data, error } = await db.from("radar_settings").select("automations_paused")
    .eq("workspace_id", job.workspace_id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.automations_paused) return false;
  const held = await db.from("jobs").update({
    status: "pending", attempts: Math.max(0, job.attempts - 1), locked_at: null,
    run_at: new Date(now.getTime() + 15 * 60_000).toISOString(),
  }).eq("id", job.id).eq("status", "running").eq("attempts", job.attempts);
  if (held.error) throw new Error(held.error.message);
  return true;
}
