import type { SupabaseClient } from "@supabase/supabase-js";
import { isProtected } from "@/modules/crm/service";
import type { Job, ModuleJobs } from "@/lib/jobs";
import { EMERGENCY, EmergencyHold } from "@/modules/maintenance/emergency";
import { EXHAUSTED, REFUSED } from "@/modules/quality/preflight";
import { pausedWorkspaces } from "@/modules/maintenance/pause";
import { TEMPLATE_COLS, checkEligibility, must, type Template } from "./context";
import { findOrCreateConversation } from "./conversations";
import { replayStatuses } from "./inbound";
import { followUpStop } from "@/modules/sales/proposal-link";
import { dispatch, queueMessage, renderTemplate } from "./send";
import { enqueueStep } from "./sequences";

export async function sequenceStep(job: Job, db: SupabaseClient) {
  const ws = job.workspace_id!;
  const { sequenceId, step } = job.payload as { sequenceId: string; step: number };
  const seq = must(await db.from("sequences").select("id, automation_id, contact_id, opportunity_id, step, status, dedupe_key")
    .eq("workspace_id", ws).eq("id", sequenceId).maybeSingle());
  if (!seq || seq.status !== "active" || seq.step !== step) return;
  const set = async (patch: Record<string, unknown>) => {
    must(await db.from("sequences").update(patch).eq("workspace_id", ws).eq("id", sequenceId).eq("status", "active"));
  };
  const stop = (reason: string) => set({ status: "stopped", stop_reason: reason, next_at: null });
  const later = async () => {
    const at = new Date(Date.now() + 3600_000);
    await set({ next_at: at.toISOString() });
    await enqueueStep(db, ws, sequenceId, step, at);
  };

  const auto = must(await db.from("automations").select("kind, template_id, delay_hours, max_steps, send_from_hour, send_to_hour, enabled")
    .eq("workspace_id", ws).eq("id", seq.automation_id).single())!;
  if (!auto.enabled) return set({ status: "paused", stop_reason: "Automação pausada" });
  if (auto.kind === "proposal_followup") {
    const why = await followUpStop(db, ws, { dedupeKey: String(seq.dedupe_key), contactId: seq.contact_id as string });
    if (why) return stop(why);
  }
  const template = must(await db.from("message_templates").select(TEMPLATE_COLS)
    .eq("workspace_id", ws).eq("id", auto.template_id).maybeSingle()) as Template | null;
  if (!template) return stop("Modelo removido");
  if (/\{\{(?!1\}\})\d+\}\}/.test(template.body)) return stop("Modelo de automação aceita apenas {{1}}");
  if (seq.opportunity_id) {
    const opp = must(await db.from("opportunities").select("stage_id,company_id,needs_triage").eq("workspace_id", ws).eq("id", seq.opportunity_id).maybeSingle());
    const stage = opp && must(await db.from("funnel_stages").select("kind").eq("workspace_id", ws).eq("id", opp.stage_id).maybeSingle());
    if (!stage || stage.kind === "won" || stage.kind === "lost") return stop("Oportunidade encerrada");
    if (auto.kind === "proposal_followup" && (opp!.needs_triage || (opp!.company_id && await isProtected(db, ws, opp!.company_id as string)))) {
      return stop("Carteira protegida");
    }
  }
  const contact = must(await db.from("contacts").select("name, phone, company_id").eq("workspace_id", ws).eq("id", seq.contact_id).single())!;
  if (!contact.phone) return stop("Contato sem telefone");
  // Acompanhar proposta é insistência comercial, mesmo sem ser modelo de marketing.
  if (auto.kind === "proposal_followup" && contact.company_id && await isProtected(db, ws, contact.company_id as string)) {
    return stop("Carteira protegida");
  }

  const spec = {
    templateId: template.id, automated: true, marketing: auto.kind === "reactivation",
    fromHour: auto.send_from_hour as number, toHour: auto.send_to_hour as number,
    // Único parâmetro automático: {{1}} = primeiro nome.
    params: template.body.includes("{{1}}") ? [String(contact.name).split(" ")[0]] : [],
  };
  const key = `seq:${sequenceId}:${step}`;
  const previous = must(await db.from("messages").select("id, status").eq("workspace_id", ws).eq("idempotency_key", key).maybeSingle());
  // Passo já enviado (queda antes de avançar): não revalida cadência, só avança.
  if (!previous || previous.status === "failed" || previous.status === "blocked") {
    const block = await checkEligibility(db, ws, {
      contactId: seq.contact_id as string, template, ...spec, excludeMessageId: previous?.id as string | undefined,
    });
    if (block) return block.temporary ? later() : stop(block.reason);
  }

  const conversation = await findOrCreateConversation(db, ws, { phone: contact.phone as string, contactId: seq.contact_id as string });
  const queued = await queueMessage(db, ws, {
    conversationId: conversation.id, body: renderTemplate(template.body, spec.params), idempotencyKey: key, spec,
  });
  const sent = await dispatch(db, ws, queued.id);
  if (sent.status === "failed") throw new Error(sent.status_detail ?? "Falha no envio");
  if (sent.status_detail === EMERGENCY) throw new EmergencyHold("whatsapp");
  // Retido pelo fiscal: volta mais tarde (o proprietário pode liberar); crítico ou limite de tentativas encerra.
  if (sent.status_detail?.startsWith(REFUSED) || sent.status_detail?.includes(EXHAUSTED)) return stop(sent.status_detail.slice(0, 200));
  if (sent.status === "blocked") return later();
  if (sent.status === "queued") return stop("Envio com resultado desconhecido");
  if (sent.status === "accepted") await replayStatuses(db, ws, sent.id);

  if (step + 1 >= (auto.max_steps as number)) return set({ status: "done", step: step + 1, next_at: null });
  const next = new Date(Date.now() + Math.max(24, auto.delay_hours as number) * 3600_000);
  await set({ step: step + 1, next_at: next.toISOString() });
  await enqueueStep(db, ws, sequenceId, step + 1, next);
}

/** Depois de um envio: falha ao marcar o prazo não pode parecer falha de envio (geraria reenvio). */
async function noteResponse(db: SupabaseClient, ws: string, conversationId: string) {
  try {
    const conv = must(await db.from("conversations").select("contact_id,opportunity_id").eq("workspace_id", ws).eq("id", conversationId).maybeSingle()) as
      { contact_id: string | null; opportunity_id: string | null } | null;
    if (!conv) return;
    const ids = conv.opportunity_id ? [conv.opportunity_id]
      : conv.contact_id
        ? (must(await db.from("opportunities").select("id").eq("workspace_id", ws).eq("contact_id", conv.contact_id)
            .gte("inbound_at", "1970-01-01")) as { id: string }[]).map((o) => o.id)
        : [];
    if (!ids.length) return;
    must(await db.from("opportunities").update({ first_response_at: new Date().toISOString() }).eq("workspace_id", ws).in("id", ids).is("first_response_at", null));
  } catch (e) {
    console.error("primeira resposta", conversationId, e instanceof Error ? e.message : e);
  }
}

async function scheduledSend(job: Job, db: SupabaseClient) {
  const sent = await dispatch(db, job.workspace_id!, job.payload.messageId as string);
  if (sent.status === "accepted") {
    await replayStatuses(db, job.workspace_id!, sent.id);
    const own = await db.from("messages").select("idempotency_key, conversation_id")
      .eq("workspace_id", job.workspace_id!).eq("id", sent.id).maybeSingle();
    // O prazo conta a saída real da resposta agendada, não a hora em que ela foi escrita.
    if (own.data?.idempotency_key?.startsWith("manual:")) await noteResponse(db, job.workspace_id!, own.data.conversation_id);
  }
  if (sent.status_detail === EMERGENCY) throw new EmergencyHold("whatsapp");
  if (sent.status === "failed") throw new Error(sent.status_detail ?? "Falha no envio");
}

export const jobs: ModuleJobs = {
  handlers: { whatsapp_sequence_step: sequenceStep, whatsapp_scheduled_send: scheduledSend },
  // Recupera passos cujo job se perdeu (folga de 2h; a chave por horário evita duplicar o pendente).
  schedule: async (db) => {
    const late = must(await db.from("sequences").select("id, workspace_id, step, next_at").eq("status", "active")
      .lt("next_at", new Date(Date.now() - 2 * 3600_000).toISOString()).limit(100)) ?? [];
    if (!late.length) return;
    const paused = await pausedWorkspaces(db);
    for (const s of late) {
      if (!paused.has(s.workspace_id)) await enqueueStep(db, s.workspace_id, s.id, s.step, new Date(s.next_at));
    }
  },
};
