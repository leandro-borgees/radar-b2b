"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { uuid } from "@/modules/crm/schemas";
import { commercialMembers } from "@/modules/crm/server";
import { advanceStage, ensureStages, moveStage } from "@/modules/crm/service";

const backTo = (form: FormData) => {
  const b = String(form.get("back") ?? "");
  return /^\/vendas(\?[\w=&-]*)?$/.test(b) ? b : "/vendas";
};
const RESULTS = { no_answer: "Não atendeu", interested: "Falei: há interesse", refused: "Sem interesse" } as const;

export async function registerResult(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const back = backTo(form), id = uuid.safeParse(form.get("id"));
  const result = String(form.get("result")) as keyof typeof RESULTS;
  if (!id.success || !(result in RESULTS)) return fail(back, "Registro inválido.");
  const { data: opp } = await supabase.from("opportunities").select("id,owner_id")
    .eq("workspace_id", workspace.id).eq("id", id.data).maybeSingle();
  if (!opp) return fail(back, "Oportunidade não encontrada.");
  const log = await supabase.from("activities")
    .insert({ workspace_id: workspace.id, opportunity_id: opp.id, kind: "contact_manual", body: RESULTS[result] });
  if (log.error) fail(back, "Não foi possível registrar.");
  const retry = result === "no_answer";
  const saved = await supabase.from("opportunities").update({
    owner_id: opp.owner_id ?? user.id,
    next_action: retry ? "Tentar contato de novo" : result === "interested" ? "Enviar proposta" : null,
    next_action_at: retry ? new Date(Date.now() + 2 * 86_400_000).toISOString() : null,
  }).eq("workspace_id", workspace.id).eq("id", opp.id).select("id");
  if (saved.error || !saved.data?.length) fail(back, "Registro salvo, mas a oportunidade não foi atualizada.");
  if (result === "refused") {
    const lost = (await ensureStages(supabase, workspace.id)).find((s) => s.kind === "lost");
    if (lost) await moveStage(supabase, adminClient(), workspace.id, opp.id, lost.name, "Sem interesse");
  } else {
    await advanceStage(supabase, adminClient(), workspace.id, opp.id, retry ? "Contato iniciado" : "Qualificada");
  }
  done(back, retry ? "Registrado. Volta para a fila em 2 dias." : "Registrado.");
}

/** Vendedor pega para si; gestão também distribui em lote. */
export async function assign(form: FormData) {
  const { supabase, workspace, user, role } = await requireContext(COMMERCIAL);
  const back = backTo(form);
  const ids = form.getAll("ids").flatMap((v) => { const r = uuid.safeParse(v); return r.success ? [r.data] : []; }).slice(0, 100);
  if (!ids.length) fail(back, "Marque ao menos uma empresa.");
  const owner = role === "sales" ? user.id : String(form.get("owner_id") || user.id);
  if (!(await commercialMembers(workspace.id)).some((m) => m.userId === owner)) fail(back, "Responsável inválido.");
  let query = supabase.from("opportunities").update({ owner_id: owner }).eq("workspace_id", workspace.id).in("id", ids);
  // Vendedor não toma o que já é de outra pessoa.
  if (role === "sales") query = query.is("owner_id", null);
  const { data, error } = await query.select("id");
  if (error) fail(back, "Não foi possível atribuir.");
  done(back, `${data?.length ?? 0} oportunidade(s) atribuída(s).`);
}

/** Mantém o registro, para a busca automática não trazer o mesmo dado de volta. */
export async function discardContact(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = backTo(form), id = uuid.safeParse(form.get("contact_id"));
  if (!id.success) return fail(back, "Contato inválido.");
  const { data, error } = await supabase.from("contacts")
    .update({ name: "Contato descartado (errado)", email: null, phone: null })
    .eq("workspace_id", workspace.id).eq("id", id.data).select("id");
  if (error || !data?.length) fail(back, "Não foi possível descartar.");
  done(back, "Contato descartado.");
}
