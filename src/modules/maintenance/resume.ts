/**
 * Ativação e retomada da pausa de emergência. Retomar não despeja a fila: cada job retido é
 * reavaliado (validade, descadastro, aprovação) e os liberados saem espaçados.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkEligibility, TEMPLATE_COLS, must, type Template } from "@/modules/whatsapp/context";
import { covers, EMERGENCY, HELD_UNTIL, type Channel } from "./emergency";
import { jobChannel, RECREATED } from "./pause";

/** Mensagem agendada mais atrasada que isso não sai mais sozinha. */
const STALE_MS = 2 * 3600_000;
const SPACING_MS = 2 * 60_000;

export type ResumeCounts = { released: number; cancelled: number; held: number };
type Held = { id: string; kind: string; payload: Record<string, unknown>; held_run_at: string | null; run_at: string };

/**
 * Grava os canais bloqueados (vazio = retomar tudo) e revisa o que estava retido.
 * `db` grava a emergência (cliente do usuário: o banco só aceita o proprietário); `admin` mexe na fila.
 */
export async function applyEmergency(db: SupabaseClient, admin: SupabaseClient, ws: string,
  input: { channels: Channel[]; reason?: string | null; userId: string }, now = new Date()): Promise<ResumeCounts> {
  // O que venceu durante a parada e o worker nem chegou a pegar também passa pela revisão.
  const before = await db.from("emergency_stops").select("channels").eq("workspace_id", ws).maybeSingle();
  if (before.error) throw new Error(before.error.message);
  const old = (before.data?.channels ?? []) as Channel[];
  const channels = [...new Set(input.channels)];
  const write = async (next: Channel[]) => must(await db.from("emergency_stops").upsert({
    workspace_id: ws, channels: next, reason: input.reason?.slice(0, 500) || null, updated_at: now.toISOString(),
    ...(next.length && !old.length ? { started_by: input.userId, started_at: now.toISOString() } : {}),
  }, { onConflict: "workspace_id" }));
  // Primeiro o que aperta (atual + novo): ampliar o bloqueio vale na hora, mesmo que a varredura falhe.
  await write([...new Set([...old, ...channels])]);
  if (old.length) {
    const overdue = must(await admin.from("jobs").select("id,kind,payload,run_at,held_run_at").eq("workspace_id", ws).eq("status", "pending")
      .is("held_at", null).lte("run_at", now.toISOString()).limit(1000)) as Held[];
    for (const job of overdue) {
      const channel = jobChannel(job);
      if (!channel || !covers(old, channel)) continue;
      must(await admin.from("jobs").update({ held_at: now.toISOString(), held_run_at: job.held_run_at ?? job.run_at, run_at: HELD_UNTIL })
        .eq("id", job.id).eq("status", "pending").is("held_at", null));
    }
  }

  await write(channels);
  const counts = await reviewHeld(admin, ws, channels, now);
  must(await admin.from("audit_log").insert({
    workspace_id: ws, actor_id: input.userId, action: channels.length ? "emergency_stop" : "emergency_resume",
    entity: "emergency_stops", entity_id: ws, detail: { canais: channels, motivo: input.reason ?? null, ...counts },
  }));
  return counts;
}

export async function heldCount(admin: SupabaseClient, ws: string) {
  const { count, error } = await admin.from("jobs").select("id", { count: "exact", head: true })
    .eq("workspace_id", ws).eq("status", "pending").not("held_at", "is", null);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

async function reviewHeld(db: SupabaseClient, ws: string, channels: Channel[], now: Date): Promise<ResumeCounts> {
  const jobs = must(await db.from("jobs").select("id,kind,payload,held_run_at,run_at").eq("workspace_id", ws).eq("status", "pending")
    .not("held_at", "is", null).order("held_run_at").limit(1000)) as Held[];
  const counts = { released: 0, cancelled: 0, held: 0 };
  for (const job of jobs) {
    const channel = jobChannel(job);
    if (channel && covers(channels, channel)) { counts.held++; continue; }
    let cancel: string | null;
    try {
      cancel = RECREATED.has(job.kind) ? "Recriado pelo agendador." : await discard(db, ws, job, now);
    } catch (e) {
      // Um job com problema continua retido; os demais seguem.
      console.error(e);
      counts.held++;
      continue;
    }
    const patch = cancel
      ? { status: "cancelled", last_error: cancel, held_at: null }
      // held_run_at fica: uma nova pausa mede o atraso pela hora original.
      : { run_at: new Date(now.getTime() + counts.released * SPACING_MS).toISOString(), last_error: null, held_at: null };
    const done = must(await db.from("jobs").update(patch).eq("id", job.id).eq("status", "pending").not("held_at", "is", null).select("id")) as unknown[];
    if (done.length) counts[cancel ? "cancelled" : "released"]++;
  }
  return counts;
}

/** Motivo para não executar mais o job retido, ou null. */
async function discard(db: SupabaseClient, ws: string, job: Held, now: Date): Promise<string | null> {
  if (job.kind === "studio.image" || job.kind === "studio.video") {
    const approval = must(await db.from("approvals").select("status,expires_at").eq("workspace_id", ws)
      .eq("id", String(job.payload.approvalId)).maybeSingle()) as { status: string; expires_at: string } | null;
    return approval?.status === "approved" && new Date(approval.expires_at) > now ? null : "Aprovação vencida ou revogada.";
  }
  // O passo de cadência revalida tudo (sequência, descadastro, carteira) quando executar.
  if (job.kind !== "whatsapp_scheduled_send") return null;

  const messageId = String(job.payload.messageId);
  const msg = must(await db.from("messages").select("status,status_detail,conversation_id,template_id,media")
    .eq("workspace_id", ws).eq("id", messageId).maybeSingle()) as
    { status: string; status_detail: string | null; conversation_id: string; template_id: string | null; media: { send?: { marketing?: boolean; automated?: boolean } } | null } | null;
  const waiting = msg && (msg.status === "queued" && (!msg.status_detail || msg.status_detail.startsWith("Agendado"))
    || msg.status === "blocked" && msg.status_detail === EMERGENCY || msg.status === "failed");
  if (!msg || !waiting) return "Mensagem já tratada ou cancelada.";

  const block = async (reason: string) => {
    must(await db.from("messages").update({ status: "blocked", status_detail: reason })
      .eq("workspace_id", ws).eq("id", messageId).eq("status", msg.status));
    return reason;
  };
  if (now.getTime() - Date.parse(job.held_run_at ?? job.run_at) > STALE_MS) {
    return block("Venceu durante a pausa de emergência: revise antes de enviar.");
  }
  const conversation = must(await db.from("conversations").select("contact_id").eq("workspace_id", ws).eq("id", msg.conversation_id).single()) as
    { contact_id: string | null };
  if (!conversation.contact_id) return block("Conversa sem contato associado.");
  const template = msg.template_id
    ? must(await db.from("message_templates").select(TEMPLATE_COLS).eq("workspace_id", ws).eq("id", msg.template_id).maybeSingle()) as Template | null
    : null;
  if (msg.template_id && !template) return block("Modelo removido.");
  const refusal = await checkEligibility(db, ws, {
    contactId: conversation.contact_id, template, automated: !!msg.media?.send?.automated,
    marketing: !!msg.media?.send?.marketing, excludeMessageId: messageId,
  });
  return refusal && !refusal.temporary ? block(refusal.reason) : null;
}
