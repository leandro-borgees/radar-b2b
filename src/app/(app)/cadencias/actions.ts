"use server";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { parseSteps } from "@/modules/cadence/rules";
import { readText, recordApplied } from "@/modules/learning/texts";
import { advanceDue, discardDraft, ensureDefaultCadences, enroll, markDone, resume, scheduleReevaluation, stopEnrollments, type Outcome } from "@/modules/cadence/service";
import { adminClient } from "@/lib/supabase/admin";
import { sendDraft } from "@/modules/cadence/send";
import { warningFor } from "@/modules/quality/preflight";
import { uuid } from "@/modules/crm/schemas";

const MANAGERS = ["owner", "commercial_manager"] as const;
const id = (form: FormData, name = "id") => {
  const r = uuid.safeParse(form.get(name));
  return r.success ? r.data : fail("/cadencias", "Identificador inválido.");
};
/** Roda fora de try/catch quem redireciona. */
async function attempt(fn: () => Promise<Outcome>): Promise<string | null> {
  try {
    const r = await fn();
    return r.ok ? null : r.reason;
  } catch (e) {
    console.error(e);
    return "Não foi possível concluir.";
  }
}

export async function createDefaults() {
  const { supabase, workspace } = await requireContext(MANAGERS);
  await ensureDefaultCadences(supabase, workspace.id);
  done("/cadencias", "Cadências padrão criadas. Nenhuma oportunidade foi inscrita.");
}

export async function saveCadence(form: FormData) {
  const { supabase, workspace, user } = await requireContext(MANAGERS);
  const cadence = id(form);
  const count = Math.min(10, Number(form.get("count")) || 0);
  const steps = parseSteps(Array.from({ length: count }, (_, i) => ({
    day: Number(form.get(`day_${i}`)), channel: String(form.get(`channel_${i}`)),
    title: String(form.get(`title_${i}`) ?? "").trim().slice(0, 120), template: String(form.get(`template_${i}`) ?? "").trim().slice(0, 1000),
  })));
  if (!steps.length || steps.length !== count || steps.some((s) => s.day > 365)) fail("/cadencias", "Cada passo precisa de dia (0 a 365), canal e título.");
  const before = await readText(supabase, workspace.id, `cadence:${cadence}`).catch(() => null);
  const { data, error } = await supabase.from("cadences").update({ steps, active: form.get("active") === "on" })
    .eq("workspace_id", workspace.id).eq("id", cadence).select("id");
  if (error || !data?.length) fail("/cadencias", "Não foi possível salvar.");
  // A trilha é gravada pelo servidor (a política de escrita é só do proprietário); falhar aqui não desfaz o salvamento.
  if (before) await recordApplied(adminClient(), workspace.id, `cadence:${cadence}`, before, steps, user.email ?? "gestão", user.id)
    .catch((e) => console.error(e));
  done("/cadencias", "Cadência salva.");
}

export async function enrollOpportunity(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const opportunityId = id(form, "opportunity_id"), cadenceId = id(form, "cadence_id");
  const contactId = uuid.safeParse(form.get("contact_id")).data ?? null;
  const back = `/cadencias?opp=${opportunityId}`;
  const problem = await attempt(async () => {
    const r = await enroll(supabase, workspace.id, { opportunityId, cadenceId, contactId });
    // O primeiro passo (D0) já aparece como tarefa.
    if (r.ok) await advanceDue(supabase, workspace.id);
    return r;
  });
  if (problem) fail(back, problem);
  done("/cadencias", "Inscrição feita. Os passos viram tarefas e rascunhos; nada é enviado.");
}

export async function processDue() {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const r = await advanceDue(supabase, workspace.id);
  done("/cadencias", `${r.created} passo(s) preparado(s), ${r.stopped} cadência(s) encerrada(s) ou pausada(s), ${r.waiting} aguardando.${r.failed ? ` ${r.failed} falharam.` : ""}`);
}

export async function changeEnrollment(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const enrollment = id(form), action = String(form.get("action"));
  if (action === "resume") {
    const problem = await attempt(() => resume(supabase, workspace.id, enrollment));
    if (problem) fail("/cadencias", problem);
    done("/cadencias", "Cadência retomada.");
  }
  if (action !== "pause" && action !== "stop") fail("/cadencias", "Ação inválida.");
  await stopEnrollments(supabase, workspace.id, { id: enrollment },
    action === "pause" ? "Pausada pelo operador" : "Encerrada pelo operador", action === "pause" ? "paused" : "stopped");
  done("/cadencias", action === "pause" ? "Cadência pausada." : "Cadência encerrada.");
}

export async function reevaluate(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const enrollmentId = id(form);
  const days = z.coerce.number().int().safeParse(form.get("days")).data ?? 0;
  const problem = await attempt(() => scheduleReevaluation(supabase, workspace.id,
    { enrollmentId, days, justification: String(form.get("justification") ?? "") }));
  if (problem) fail("/cadencias", problem);
  done("/cadencias", "Nova avaliação agendada.");
}

export async function handleDraft(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const message = id(form), action = String(form.get("action"));
  if (action === "send") {
    // O cliente admin ignora RLS: antes, o usuário precisa enxergar o rascunho.
    const own = await supabase.from("outreach_messages").select("id").eq("workspace_id", workspace.id).eq("id", message).maybeSingle();
    if (own.error || !own.data) fail("/cadencias", "Rascunho não encontrado.");
    const r = await sendDraft(adminClient(), workspace.id, message);
    if (r.status === "sent") done("/cadencias", `E-mail entregue ao provedor.${await warningFor(adminClient(), workspace.id, "email", message)}`);
    if (r.status === "simulated") done("/cadencias", `Simulação: nada foi enviado e o rascunho continua pendente.${await warningFor(adminClient(), workspace.id, "email", message)}`);
    fail("/cadencias", r.reason ?? "Não foi possível enviar.");
  }
  if (action === "done") {
    const problem = await attempt(() => markDone(supabase, workspace.id, message, String(form.get("result") ?? "").trim()));
    if (problem) fail("/cadencias", problem);
    done("/cadencias", "Registrado como feito manualmente.");
  }
  if (action === "discard") {
    if (!(await discardDraft(supabase, workspace.id, message))) fail("/cadencias", "Rascunho já tratado.");
    done("/cadencias", "Rascunho descartado e tarefa do passo concluída.");
  }
  const body = String(form.get("body") ?? "").trim().slice(0, 4000);
  if (action !== "save" || !body) fail("/cadencias", "Ação inválida ou texto vazio.");
  const { data, error } = await supabase.from("outreach_messages").update({ body })
    .eq("workspace_id", workspace.id).eq("id", message).eq("status", "draft").select("id");
  if (error || !data?.length) fail("/cadencias", "Não foi possível salvar.");
  done("/cadencias", "Texto salvo. Nada foi enviado.");
}
