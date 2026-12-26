"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { pauseLiveCampaigns, type PauseRow } from "@/modules/ads/emergency-pause";
import { setDailyLimit } from "@/modules/agents/budget";
import { rejectApproval } from "@/modules/agents/rejection";
import { cancelTask, createTask } from "@/modules/agents/runtime";
import { CHANNEL_LABEL, type Channel } from "@/modules/maintenance/emergency";
import { resumeDecided } from "@/modules/processes/service";
import { applyEmergency, type ResumeCounts } from "@/modules/maintenance/resume";

const back = (form: FormData) => (form.get("back") === "aprovacoes" ? "/comando/aprovacoes" : "/comando");

export async function decide(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  const path = back(form);
  const input = z.object({ id: z.uuid(), hash: z.string().min(1).max(200), decision: z.enum(["approve", "reject", "correct"]) })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(path, "Pedido inválido.");
  const { id, hash, decision } = input.data;
  // O hash é o do conteúdo exibido: se mudou, o banco recusa.
  if (decision === "approve") {
    const { data, error } = await supabase.rpc("decide_approval", { p_id: id, p_approve: true, p_hash: hash });
    if (error || data !== true) return fail(path, "Não foi possível decidir: o pedido mudou, venceu ou já foi decidido.");
  } else {
    const problem = await rejectApproval(supabase, adminClient(), workspace.id, user.id,
      { id, hash, reason: String(form.get("reason") ?? ""), correction: decision === "correct" });
    if (problem) return fail(path, problem);
  }
  // Etapa de processo anda já, sem esperar o agendador (que repete se isto falhar).
  try { await resumeDecided(adminClient(), workspace.id); }
  catch (e) { console.error(e); }
  revalidatePath(path);
  done(path, decision === "approve" ? "Aprovação registrada." : decision === "correct" ? "Correção pedida; o pedido foi reprovado." : "Pedido reprovado.");
}

export async function setPause(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const paused = form.get("paused") === "1";
  const { error } = await supabase.from("radar_settings").upsert(
    { workspace_id: workspace.id, automations_paused: paused, updated_at: new Date().toISOString() }, { onConflict: "workspace_id" });
  if (error) return fail("/comando", "Não foi possível alterar a interrupção.");
  revalidatePath("/comando");
  done("/comando", paused ? "Automações interrompidas." : "Automações liberadas.");
}

export async function setEmergency(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  if (form.get("confirm") !== "on") return fail("/comando", "Marque a confirmação da pausa de emergência.");
  const resume = form.get("mode") === "resume";
  const channels = resume ? [] : z.array(z.enum(Object.keys(CHANNEL_LABEL) as [Channel, ...Channel[]])).catch([]).parse(form.getAll("channel"));
  if (!resume && !channels.length) return fail("/comando", "Escolha ao menos um canal para bloquear.");
  let counts: ResumeCounts | null = null;
  try {
    counts = await applyEmergency(supabase, adminClient(), workspace.id,
      { channels, reason: String(form.get("reason") ?? "").trim(), userId: user.id });
  } catch (e) { console.error(e); }
  if (!counts) return fail("/comando", "Não foi possível alterar a pausa de emergência. Confira se a migração 0026 foi aplicada.");
  revalidatePath("/comando");
  done("/comando", `${channels.length ? "Pausa de emergência aplicada." : "Pausa de emergência encerrada."} `
    + `Liberados: ${counts.released}. Cancelados: ${counts.cancelled}. Continuam retidos: ${counts.held}.`);
}

export async function pauseAdsNow(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  if (form.get("confirm") !== "on") return fail("/comando", "Marque a confirmação para pausar as campanhas.");
  let results: PauseRow[] | null = null;
  try {
    results = await pauseLiveCampaigns(supabase, adminClient(), workspace.id, user.id, { timeZone: workspace.timezone });
  } catch (e) { console.error(e); }
  if (!results) return fail("/comando", "A tentativa de pausar foi interrompida. Veja abaixo a situação de cada campanha e confira na plataforma.");
  revalidatePath("/comando");
  const count = (state: PauseRow["state"]) => results.filter((r) => r.state === state).length;
  const summary = `Pausadas e conferidas: ${count("paused")}. Sem confirmação: ${count("uncertain")}. Não foi possível: ${count("failed")}.`;
  if (count("paused") < results.length) return fail("/comando", `${summary} Veja o que fazer em cada uma na pausa de emergência.`);
  done("/comando", results.length ? summary : "Nenhuma campanha publicada pelo Radar para pausar.");
}

export async function revokeAll(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  if (form.get("confirm") !== "on") return fail("/comando", "Marque a confirmação para revogar.");
  const { data, error } = await supabase.rpc("revoke_approvals", { p_ws: workspace.id });
  if (error) return fail("/comando", "Não foi possível revogar as autorizações.");
  revalidatePath("/comando");
  done("/comando", `${Number(data)} autorização(ões) revogada(s).`);
}

export async function generatePlan() {
  const { workspace, user } = await requireContext(["owner", "commercial_manager"]);
  let problem = "";
  try {
    await createTask(adminClient(), workspace.id, {
      agent: "director", kind: "director.plan", title: "Plano do dia", createdBy: user.id,
      // Cliques repetidos no mesmo minuto não duplicam.
      dedupeKey: `manual:director:${today(workspace.timezone)}:${Math.floor(Date.now() / 60_000)}`,
    });
  } catch (e) {
    console.error(e);
    problem = "Não foi possível colocar o plano na fila.";
  }
  if (problem) return fail("/comando", problem);
  revalidatePath("/comando");
  done("/comando", "Plano na fila. Ele aparece aqui depois que for executado.");
}

export async function completeTask(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = z.uuid().safeParse(form.get("id")).data;
  if (!id) return fail("/comando", "Tarefa inválida.");
  const { data, error } = await supabase.from("tasks").update({ done_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id).eq("id", id).is("done_at", null).select("id");
  if (error || !data?.length) return fail("/comando", "Não foi possível concluir a tarefa.");
  revalidatePath("/comando");
  done("/comando", "Tarefa concluída.");
}

export async function startCycle() {
  const { workspace, user } = await requireContext(["owner", "commercial_manager"]);
  let problem = "";
  try {
    await createTask(adminClient(), workspace.id, {
      agent: "director", kind: "director.cycle", title: "Ciclo comercial completo", createdBy: user.id,
      dedupeKey: `manual:director.cycle:${Math.floor(Date.now() / 60_000)}`,
    });
  } catch (e) {
    console.error(e);
    problem = "Não foi possível colocar o ciclo na fila.";
  }
  if (problem) return fail("/comando", problem);
  revalidatePath("/comando");
  done("/comando", "Ciclo na fila. Atualize a página para acompanhar as etapas.");
}

export async function cancelCycle(form: FormData) {
  const { workspace } = await requireContext(["owner", "commercial_manager"]);
  const id = z.uuid().safeParse(form.get("id")).data;
  if (!id) return fail("/comando", "Ciclo inválido.");
  let ok = false;
  try { ok = await cancelTask(adminClient(), workspace.id, id); }
  catch (e) { console.error(e); }
  if (!ok) return fail("/comando", "Não foi possível cancelar: o ciclo já terminou.");
  revalidatePath("/comando");
  done("/comando", "Ciclo cancelado. O que já foi gravado continua; nenhuma etapa nova roda.");
}

export async function saveDailyLimit(form: FormData) {
  const { workspace } = await requireContext(["owner"]);
  const raw = String(form.get("tokens") ?? "").trim();
  const tokens = z.coerce.number().int().min(0).max(100_000_000).safeParse(raw).data;
  if (raw && tokens === undefined) return fail("/comando", "Informe um número inteiro de tokens.");
  let ok = false;
  try { await setDailyLimit(adminClient(), workspace.id, raw ? tokens! : null); ok = true; }
  catch (e) { console.error(e); }
  if (!ok) return fail("/comando", "Não foi possível salvar o teto diário.");
  revalidatePath("/comando");
  done("/comando", raw ? "Teto diário salvo." : "Teto diário removido.");
}
