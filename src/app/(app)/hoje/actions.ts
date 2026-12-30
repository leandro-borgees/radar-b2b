"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { registerContact, stopEnrollments } from "@/modules/cadence/service";
import { isProtected } from "@/modules/crm/service";
import { zonedToIso } from "@/modules/crm/util";
import { approachBy } from "@/modules/radar/deadline";
import { isoDate } from "@/modules/radar/text";
import { recalculate, rescore } from "@/modules/scoring/service";

const backTo = (form: FormData) => {
  const b = String(form.get("back") ?? "");
  return /^\/hoje(\?[\w=&%+.-]*)?$/.test(b) ? b : "/hoje";
};
async function load(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const back = backTo(form), id = z.uuid().safeParse(form.get("id")).data;
  const { data } = id ? await ctx.supabase.from("opportunities").select("id,event_id,company_id,needs_triage")
    .eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle() : { data: null };
  if (!data) fail(back, "Oportunidade não encontrada.");
  return { ...ctx, back, id: id!, eventId: data!.event_id as string | null, companyId: data!.company_id as string | null, triage: !!data!.needs_triage };
}
const saved = (back: string, msg: string): never => { revalidatePath("/hoje"); return done(back, msg); };

export async function savePlan(form: FormData) {
  const { supabase, workspace, user, id, eventId, back } = await load(form);
  const desired = isoDate(String(form.get("desired_delivery") ?? ""));
  const whenRaw = String(form.get("next_action_at") ?? "");
  const when = whenRaw ? zonedToIso(whenRaw, workspace.timezone) : null;
  if (whenRaw && !when) fail(back, "Data e hora inválidas.");
  const event = eventId ? (await supabase.from("events").select("starts_on").eq("workspace_id", workspace.id).eq("id", eventId).maybeSingle()).data : null;
  const by = approachBy({ desiredDelivery: desired, eventStart: event?.starts_on, rules: workspace.commercial_rules }).date;
  const { error, data } = await supabase.from("opportunities").update({
    next_action: String(form.get("next_action") ?? "").trim().slice(0, 500) || null,
    next_action_at: when, desired_delivery: desired,
    // Sem data para calcular, mantém o que foi definido à mão.
    ...(by ? { approach_by: by } : {}),
    ...(form.get("assume") === "on" ? { owner_id: user.id } : {}),
  }).eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(back, "Não foi possível salvar.");
  await rescore(supabase, workspace.id, [id]);
  saved(back, "Plano salvo.");
}

export async function setPriority(form: FormData) {
  const { supabase, workspace, id, back } = await load(form);
  const level = z.coerce.number().int().min(1).max(3).safeParse(form.get("priority") || undefined);
  const reason = String(form.get("reason") ?? "").trim().slice(0, 300);
  if (level.success && reason.length < 5) fail(back, "Justifique a prioridade (mínimo de 5 caracteres).");
  const { error, data } = await supabase.from("opportunities")
    .update({ manual_priority: level.success ? level.data : null, priority_reason: level.success ? reason : null })
    .eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(back, "Não foi possível salvar.");
  const note = level.success ? `Prioridade manual ${level.data}: ${reason}` : "Prioridade manual removida";
  await supabase.from("activities").insert({ workspace_id: workspace.id, opportunity_id: id, kind: "note", body: note });
  saved(back, "Prioridade salva.");
}

export async function logQuick(form: FormData) {
  const { supabase, workspace, id, back, companyId, triage } = await load(form);
  if (form.get("kind") === "reply") {
    const { error } = await supabase.from("activities").insert({ workspace_id: workspace.id, opportunity_id: id, kind: "return_manual", body: "Cliente respondeu" });
    if (error) fail(back, "Não foi possível registrar.");
    await stopEnrollments(supabase, workspace.id, { opportunityId: id }, "Houve resposta");
    saved(back, "Resposta registrada. Cadência encerrada.");
  }
  if (triage) fail(back, "Aguardando triagem: não registre contato comercial ainda.");
  if (companyId && await isProtected(supabase, workspace.id, companyId)) fail(back, "Conta protegida: contato bloqueado sem exceção vigente.");
  await registerContact(supabase, workspace.id, id, "Contato feito manualmente");
  saved(back, "Contato registrado.");
}

export async function recalcScores(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = backTo(form);
  let count = -1;
  try {
    count = await recalculate(supabase, workspace.id);
  } catch (e) {
    console.error(e);
  }
  if (count < 0) fail(back, "Não foi possível recalcular as chances.");
  saved(back, `Chance recalculada em ${count} oportunidade(s).`);
}
