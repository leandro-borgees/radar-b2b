/** Regras para reprocessar um job falho sem repetir envio de mensagem ou de conversão. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { mask } from "@/modules/ai/mask";
import { CLEANUP_KIND } from "./jobs";

export const KIND_LABEL: Record<string, string> = {
  "ads.conversion": "Envio de conversão",
  "ads.import": "Importação de métricas de anúncios",
  "radar.collect": "Coleta do radar de eventos",
  whatsapp_scheduled_send: "Mensagem agendada no WhatsApp",
  whatsapp_sequence_step: "Passo de sequência no WhatsApp",
  [CLEANUP_KIND]: "Limpeza de arquivos soltos",
};

/** Repetir não tem efeito externo duplicado: os executores gravam sem duplicar. */
const IDEMPOTENT = new Set(["ads.import", "radar.collect", CLEANUP_KIND]);

export const canOfferRetry = (kind: string) =>
  IDEMPOTENT.has(kind) || kind === "whatsapp_scheduled_send" || kind === "whatsapp_sequence_step";

/** Erro de provedor ou do banco é texto livre: mascara dados pessoais e segredos antes de exibir. */
export const safeError = (text: string | null) =>
  !text ? "—" : mask(text
    .replace(/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/g, "$1?[oculto]")
    .replace(/bearer\s+\S+/gi, "Bearer [oculto]")
    .replace(/([\w-]*(?:token|secret|key|password|authorization))(["']?\s*[=:]\s*["']?)[^\s"',&}]+/gi, "$1$2[oculto]")
    .replace(/[A-Za-z0-9_-]{25,}/g, "[oculto]")).slice(0, 200);

type Message = { status: string; status_detail: string | null };
/** "queued" com detalhe diferente de agendamento = envio em curso ou com resultado desconhecido. */
const uncertain = (m: Message) => m.status === "queued" && !!m.status_detail && !m.status_detail.startsWith("Agendado");
const UNSURE = "O resultado do envio é desconhecido: confira no WhatsApp. Reprocessar poderia duplicar a mensagem.";

function row<T>(r: { data: T | null; error: { message: string } | null }) {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

/** null = pode reprocessar; texto = motivo da recusa. Erro de consulta lança. */
export async function retryBlock(db: SupabaseClient, workspaceId: string,
  job: { kind: string; payload: Record<string, unknown> | null }): Promise<string | null> {
  if (IDEMPOTENT.has(job.kind)) return null;
  const payload = job.payload ?? {};
  const message = async (column: "id" | "idempotency_key", value: string) =>
    row<Message>(await db.from("messages").select("status, status_detail")
      .eq("workspace_id", workspaceId).eq(column, value).maybeSingle());

  if (job.kind === "whatsapp_scheduled_send") {
    const m = await message("id", String(payload.messageId));
    if (!m) return "Mensagem não encontrada.";
    if (uncertain(m)) return UNSURE;
    return m.status === "failed" || m.status === "queued" ? null : "Esta mensagem já foi processada ou cancelada.";
  }
  if (job.kind === "whatsapp_sequence_step") {
    const id = String(payload.sequenceId), step = Number(payload.step);
    const seq = row<{ status: string; step: number }>(await db.from("sequences").select("status, step")
      .eq("workspace_id", workspaceId).eq("id", id).maybeSingle());
    if (!seq || seq.status !== "active" || seq.step !== step) return "A sequência não está mais neste passo. Cancele o job.";
    const m = await message("idempotency_key", `seq:${id}:${step}`);
    // Mensagem já aceita é segura: o executor apenas avança a sequência, sem reenviar.
    return m && uncertain(m) ? UNSURE : null;
  }
  // Conversões: o agendador já reenfileira as elegíveis; um reenvio manual poderia correr em paralelo.
  if (job.kind === "ads.conversion") return "Conversões são repetidas automaticamente pelo agendador quando é seguro.";
  return "Este tipo de job não pode ser reprocessado.";
}
