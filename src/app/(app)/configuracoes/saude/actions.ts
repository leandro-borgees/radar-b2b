"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { uuid } from "@/modules/crm/schemas";
import { ALERT_KIND } from "@/modules/health/service";
import { CHANNEL_LABEL, type Channel } from "@/modules/maintenance/emergency";
import { applyEmergency, type ResumeCounts } from "@/modules/maintenance/resume";

const PATH = "/configuracoes/saude";

export async function resolveAlert(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { error } = await supabase.from("tasks").update({ done_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id).eq("kind", ALERT_KIND).eq("id", uuid.parse(form.get("id")));
  if (error) fail(PATH, "Não foi possível marcar o alerta.");
  done(PATH, "Alerta marcado como visto.");
}

/** Só o proprietário muda a pausa de emergência; a tabela também só aceita gravação dele (RLS). */
export async function setEmergency(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  if (form.get("confirm") !== "on") return fail(PATH, "Marque a confirmação da pausa de emergência.");
  const resume = form.get("mode") === "resume";
  const channels = resume ? [] : z.array(z.enum(Object.keys(CHANNEL_LABEL) as [Channel, ...Channel[]])).catch([]).parse(form.getAll("channel"));
  if (!resume && !channels.length) return fail(PATH, "Escolha ao menos um canal para bloquear.");
  let counts: ResumeCounts | null = null;
  try {
    counts = await applyEmergency(supabase, adminClient(), workspace.id,
      { channels, reason: String(form.get("reason") ?? "").trim(), userId: user.id });
  } catch (e) { console.error(e); }
  if (!counts) return fail(PATH, "Não foi possível alterar a pausa de emergência. Confira se a migração 0026 foi aplicada.");
  revalidatePath(PATH);
  done(PATH, `${channels.length ? "Pausa de emergência aplicada." : "Pausa de emergência encerrada."} `
    + `Liberados: ${counts.released}. Cancelados: ${counts.cancelled}. Continuam retidos: ${counts.held}.`);
}
