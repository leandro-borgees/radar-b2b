import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueue } from "@/lib/jobs";
import { checkEligibility, must } from "./context";

export type AutomationKind = "briefing_ack" | "missing_info" | "proposal_followup" | "reactivation";

/** CONTRATO (dono: frente WhatsApp). Todas exigem cliente admin. */
export async function stopSequences(admin: SupabaseClient, workspaceId: string,
  target: { opportunityId?: string; contactId?: string }, reason: string): Promise<void> {
  for (const [column, value] of [["opportunity_id", target.opportunityId], ["contact_id", target.contactId]] as const) {
    if (!value) continue;
    must(await admin.from("sequences").update({ status: "stopped", stop_reason: reason, next_at: null })
      .eq("workspace_id", workspaceId).eq(column, value).in("status", ["active", "paused"]));
  }
}

/** Por que este contato não pode receber automação agora; null se pode. */
export async function automationBlock(admin: SupabaseClient, workspaceId: string, contactId: string,
  category: "utility" | "marketing"): Promise<string | null> {
  // Supõe um modelo aprovado: o modelo real é conferido de novo no envio.
  const block = await checkEligibility(admin, workspaceId, {
    contactId, automated: true, marketing: category === "marketing",
    template: { id: "", name: "", kind: "provider_template", category, language: "pt_BR", body: "", internal_approved_at: "ok", provider_status: "APPROVED" },
  });
  return block?.reason ?? null;
}

export async function enqueueStep(admin: SupabaseClient, workspaceId: string, sequenceId: string, step: number, runAt: Date) {
  await enqueue(admin, {
    workspaceId, kind: "whatsapp_sequence_step", payload: { sequenceId, step }, runAt,
    // O horário entra na chave para permitir reagendar o mesmo passo.
    dedupeKey: `wa:seq:${sequenceId}:${step}:${runAt.toISOString()}`,
  });
}

/** Cria a sequência uma única vez por dedupeKey. Não envia nada: o worker revalida tudo na hora. */
export async function startSequence(admin: SupabaseClient, workspaceId: string, input: {
  contactId: string; opportunityId?: string; automationKind: AutomationKind; dedupeKey: string;
}): Promise<{ started: true; id: string } | { started: false; reason: string }> {
  const automation = must(await admin.from("automations").select("id, delay_hours, template_id")
    .eq("workspace_id", workspaceId).eq("kind", input.automationKind).eq("enabled", true).limit(1))?.[0];
  if (!automation?.template_id) return { started: false, reason: "Automação desligada ou sem modelo." };
  const nextAt = new Date(Date.now() + Number(automation.delay_hours) * 3600_000);
  const { error } = await admin.from("sequences").insert({
    workspace_id: workspaceId, automation_id: automation.id, contact_id: input.contactId,
    opportunity_id: input.opportunityId ?? null, dedupe_key: input.dedupeKey, next_at: nextAt.toISOString(),
  });
  if (error) {
    if (error.code === "23505") return { started: false, reason: "Sequência já criada." };
    throw new Error(error.message);
  }
  const row = must(await admin.from("sequences").select("id").eq("workspace_id", workspaceId).eq("dedupe_key", input.dedupeKey).single())!;
  await enqueueStep(admin, workspaceId, row.id as string, 0, nextAt);
  return { started: true, id: row.id as string };
}
