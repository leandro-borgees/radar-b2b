"use server";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { loadContext, purposeOf } from "@/modules/cadence/context";
import { channelBlock } from "@/modules/cadence/eligibility";
import { optOut, registerContact, stopEnrollments } from "@/modules/cadence/service";
import { uuid } from "@/modules/crm/schemas";
import { commercialMembers } from "@/modules/crm/server";
import { advanceStage, ensureStages, moveStage } from "@/modules/crm/service";
import { waLink } from "@/modules/crm/util";
import { rescore } from "@/modules/scoring/service";

/** Volta para a mesma tela com os filtros; nunca para fora do Radar. */
const backTo = (form: FormData) => {
  const b = String(form.get("back") ?? "");
  return /^\/(vendas|hoje|cadencias)(\?[\w=&%+.-]*)?$/.test(b) ? b : "/vendas";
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
  const retry = result === "no_answer";
  // Tentativa sem resposta não conta como primeiro atendimento (SLA).
  if (retry) {
    const log = await supabase.from("activities")
      .insert({ workspace_id: workspace.id, opportunity_id: opp.id, kind: "contact_manual", body: RESULTS[result] });
    if (log.error) fail(back, "Não foi possível registrar.");
  } else {
    await registerContact(supabase, workspace.id, opp.id, RESULTS[result]);
    await stopEnrollments(supabase, workspace.id, { opportunityId: opp.id }, result === "refused" ? "Sem interesse" : "Houve resposta");
  }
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
  await stopEnrollments(supabase, workspace.id, { contactId: id.data }, "Contato marcado como errado");
  const { data, error } = await supabase.from("contacts")
    .update({ name: "Contato descartado (errado)", email: null, phone: null, status: "invalid" })
    .eq("workspace_id", workspace.id).eq("id", id.data).select("id");
  if (error || !data?.length) fail(back, "Não foi possível descartar.");
  done(back, "Contato descartado.");
}

export async function optOutContact(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = backTo(form), id = uuid.safeParse(form.get("contact_id"));
  if (!id.success) return fail(back, "Contato inválido.");
  let problem = false;
  try {
    await optOut(supabase, workspace.id, id.data, "Descadastro registrado pelo operador");
  } catch (e) {
    console.error(e);
    problem = true;
  }
  if (problem) fail(back, "Não foi possível registrar o descadastro.");
  const { data: person } = await supabase.from("contacts").select("company_id").eq("workspace_id", workspace.id).eq("id", id.data).maybeSingle();
  let affected = supabase.from("opportunities").select("id").eq("workspace_id", workspace.id);
  affected = person?.company_id ? affected.or(`contact_id.eq.${id.data},company_id.eq.${person.company_id}`) : affected.eq("contact_id", id.data);
  await rescore(supabase, workspace.id, ((await affected.limit(50)).data ?? []).map((o) => o.id));
  done(back, "Descadastro registrado. Cadências encerradas e envios bloqueados em todos os canais.");
}

/** Abre o wa.me só depois de conferir a permissão no servidor. Não significa que foi enviado. */
export async function openWhatsAppLink(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = backTo(form), id = uuid.safeParse(form.get("id")), contactId = uuid.safeParse(form.get("contact_id"));
  const text = String(form.get("text") ?? "").trim().slice(0, 1500);
  if (!id.success || !contactId.success || !text) return fail(back, "Dados inválidos.");
  const ctx = await loadContext(supabase, workspace.id, id.data, contactId.data);
  const contact = ctx.contacts.find((c) => c.id === contactId.data);
  if (!contact) return fail(back, "Contato inválido para esta oportunidade.");
  if (ctx.opp.needs_triage) fail(back, "Aguardando triagem da gestão (carteira protegida).");
  if (ctx.protectedAccount) fail(back, "Conta protegida: contato bloqueado sem exceção vigente.");
  const block = channelBlock("whatsapp", contact, ctx.suppressions, purposeOf(ctx));
  if (block) fail(back, `WhatsApp recusado: ${block}.`);
  const { error } = await supabase.from("activities").insert({
    workspace_id: workspace.id, opportunity_id: id.data, kind: "whatsapp_click",
    body: `Abriu o WhatsApp com rascunho (envio não confirmado): ${text}`,
  });
  if (error) fail(back, "Não foi possível registrar o clique.");
  redirect(waLink(contact.phone!, text));
}
