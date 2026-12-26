"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { uuid } from "@/modules/crm/schemas";
import { audit } from "@/modules/crm/server";
import { retryBlock } from "@/modules/maintenance/retry";

const PATH = "/configuracoes/tarefas";
const CHANGED = "O job não está mais como falho. Atualize a página.";

/** jobs não tem policy de RLS: cliente admin, sempre filtrado pelo workspace resolvido no servidor. */
async function failedJob(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const id = uuid.safeParse(form.get("id"));
  if (!id.success) return fail(PATH, "Job inválido.");
  const db = adminClient();
  const { data, error } = await db.from("jobs").select("id,kind,payload,attempts")
    .eq("workspace_id", ctx.workspace.id).eq("id", id.data).eq("status", "failed").maybeSingle();
  if (error) return fail(PATH, "Não foi possível consultar o job.");
  if (!data) return fail(PATH, CHANGED);
  return { ctx, db, job: data };
}

export async function retryJob(form: FormData) {
  const { ctx, db, job } = await failedJob(form);
  let block: string | null;
  try {
    block = await retryBlock(db, ctx.workspace.id, job);
  } catch {
    block = "Não foi possível conferir se é seguro reprocessar. Tente de novo.";
  }
  if (block) fail(PATH, block);
  // attempts volta a zero: claim_jobs ignora quem já atingiu o limite.
  const { data, error } = await db.from("jobs")
    // manual: pedido por uma pessoa, roda mesmo com as automações interrompidas (sequências não).
    .update({ payload: { ...job.payload, manual: job.kind !== "whatsapp_sequence_step" }, status: "pending", attempts: 0, run_at: new Date().toISOString(), locked_at: null, last_error: null })
    .eq("workspace_id", ctx.workspace.id).eq("id", job.id).eq("status", "failed").select("id");
  if (error || !data?.length) fail(PATH, CHANGED);
  await audit(ctx, "job_retry", "jobs", job.id, { tipo: job.kind, tentativas: job.attempts });
  done(PATH, "Job devolvido à fila.");
}

export async function cancelJob(form: FormData) {
  const { ctx, db, job } = await failedJob(form);
  const { data, error } = await db.from("jobs").update({ status: "cancelled" })
    .eq("workspace_id", ctx.workspace.id).eq("id", job.id).eq("status", "failed").select("id");
  if (error || !data?.length) fail(PATH, CHANGED);
  await audit(ctx, "job_cancel", "jobs", job.id, { tipo: job.kind, tentativas: job.attempts });
  done(PATH, "Job cancelado.");
}
