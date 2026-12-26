/**
 * Interrupção geral (`radar_settings.automations_paused`) aplicada aos jobs automáticos.
 * O que uma pessoa pediu (mensagem agendada, busca de contatos, imagem, coleta manual ou
 * reprocessada) continua. Agentes de IA já são barrados pelo próprio runtime.
 * A pausa de emergência (emergency.ts) vale também para o que foi pedido à mão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Job } from "@/lib/jobs";
import { UNREADABLE, covers, emergencyState, parkJob, type Channel } from "./emergency";

export async function pausedWorkspaces(db: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await db.from("radar_settings").select("workspace_id").eq("automations_paused", true);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((r) => r.workspace_id as string));
}

const AUTOMATIC = new Set([
  "whatsapp_sequence_step", "ads.conversion", "ads.import", "signals.pncp", "radar.collect",
  "intel.collect", "intel.refresh", "scoring.recalculate", "maintenance.orphan_files", "connector.sync",
]);

/** `manual` marca reprocessamento pedido na tela; `run`, a varredura do PNCP pedida à mão. */
export const isAutomatic = (job: Pick<Job, "kind" | "payload">) =>
  AUTOMATIC.has(job.kind) && !job.payload?.manual && !job.payload?.run;

/**
 * Canal externo de cada tipo de job na pausa de emergência. null = só lê ou grava localmente
 * (os efeitos que houver dentro são conferidos logo antes da chamada remota).
 * Tipo novo sem classificação é retido por segurança.
 */
export const JOB_CHANNEL: Record<string, Channel | null> = {
  whatsapp_sequence_step: "whatsapp", whatsapp_scheduled_send: "whatsapp", "cadence.send": "email",
  "ads.conversion": "ads", "studio.image": "media",
  "social.publish": "integrations", "reputation.reply": "integrations",
  // Só o pedido novo é pago; acompanhar o que já foi pedido é leitura (conferido em runVideoJob).
  "studio.video": null,
  "ads.import": null, "agent.run": null, "cadence.advance": null, "contacts.find": null, "intel.collect": null,
  "intel.refresh": null, "maintenance.orphan_files": null, "radar.collect": null, "scoring.recalculate": null,
  "connector.sync": null, "meeting.transcribe": "media",
  "ads.reconcile": null, // só lê o provedor
  "signals.pncp": null, "tenders.pncp": null, "tenders.pncp.extras": null,
};
/** Periódicos que o agendador recria: são cancelados em vez de retidos, para não se acumularem. */
export const RECREATED = new Set(["cadence.send", "ads.conversion"]);

export const jobChannel = (job: Pick<Job, "kind" | "payload">): Channel | null => {
  if (job.kind === "studio.video") return job.payload?.poll ? null : "media";
  return job.kind in JOB_CHANNEL ? JOB_CHANNEL[job.kind] : "all";
};

/** Emergência no canal do job: retém (ou cancela o periódico). Devolve true se não deve executar. */
async function holdForEmergency(db: SupabaseClient, job: Job, now: Date): Promise<boolean> {
  // O vídeo novo é retido por runVideoJob, que sabe distinguir pedido de acompanhamento.
  const channel = job.kind === "studio.video" ? null : jobChannel(job);
  if (!job.workspace_id || !channel) return false;
  const { available, channels } = await emergencyState(db, job.workspace_id);
  // Sem a tabela, o job com efeito externo espera (sem gastar tentativa) até o banco ser corrigido.
  if (!available) return postpone(db, job, now, UNREADABLE);
  // Tipo desconhecido ("all") é retido com qualquer emergência ligada.
  if (channel === "all" ? !channels.length : !covers(channels, channel)) return false;
  if (!RECREATED.has(job.kind)) {
    await parkJob(db, job, now);
    return true;
  }
  const { error } = await db.from("jobs").update({ status: "cancelled", locked_at: null, last_error: "Cancelado pela pausa de emergência." })
    .eq("id", job.id).eq("status", "running").eq("attempts", job.attempts);
  if (error) throw new Error(error.message);
  return true;
}

/**
 * Adia (sem gastar tentativa) o job automático de uma operação interrompida: nada se perde e
 * ele volta a rodar depois da liberação. Devolve true quando adiou.
 */
export async function holdIfPaused(db: SupabaseClient, job: Job, now = new Date()): Promise<boolean> {
  if (await holdForEmergency(db, job, now)) return true;
  if (!job.workspace_id || !isAutomatic(job)) return false;
  const { data, error } = await db.from("radar_settings").select("automations_paused")
    .eq("workspace_id", job.workspace_id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.automations_paused) return false;
  return postpone(db, job, now);
}

/** Adia 15 minutos sem gastar tentativa. */
async function postpone(db: SupabaseClient, job: Job, now: Date, reason?: string): Promise<true> {
  const { error } = await db.from("jobs").update({
    status: "pending", attempts: Math.max(0, job.attempts - 1), locked_at: null,
    run_at: new Date(now.getTime() + 15 * 60_000).toISOString(), ...(reason && { last_error: reason }),
  }).eq("id", job.id).eq("status", "running").eq("attempts", job.attempts);
  if (error) throw new Error(error.message);
  return true;
}
