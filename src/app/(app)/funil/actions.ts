"use server";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { loadContext, purposeOf } from "@/modules/cadence/context";
import { channelBlock } from "@/modules/cadence/eligibility";
import { registerContact, stopEnrollments } from "@/modules/cadence/service";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { detailSchema, exceptionSchema, logSchema, uuid, viabilitySchema } from "@/modules/crm/schemas";
import { audit, commercialMembers, parse } from "@/modules/crm/server";
import { ensureStages, isProtected, moveStage } from "@/modules/crm/service";
import { stageByKey } from "@/modules/crm/stages";
import { CHANNELS, LOSS_REASONS, MAX_FILE_BYTES, waLink, zonedToIso } from "@/modules/crm/util";
import { inspectUpload, isUploadPath, signUpload } from "@/modules/sales/direct-upload";
import { ALL_MIMES, safeName } from "@/modules/sales/files";
import { rescore } from "@/modules/scoring/service";

type Ctx = Awaited<ReturnType<typeof requireContext>>;

async function load(ctx: Ctx, id: string) {
  const { data } = await ctx.supabase.from("opportunities")
    .select("id,company_id,contact_id,needs_triage,attributed_origin")
    .eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle();
  if (!data) return fail("/funil", "Oportunidade não encontrada.");
  return data;
}
async function target(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  return { ctx, id, path: `/funil/${id}`, opp: await load(ctx, id) };
}
const deadline = (value: string | undefined, tz: string, path: string) =>
  value ? zonedToIso(value, tz) ?? fail(path, "Data e hora inválidas.") : null;

export async function moveOpportunity(form: FormData) {
  const { ctx, id, opp, path } = await target(form);
  const asked = String(form.get("back") ?? "");
  const back = /^\/funil(\?[\w=&%+.-]*)?$/.test(asked) ? asked : path;
  const stages = await ensureStages(ctx.supabase, ctx.workspace.id);
  const stage = stages.find((s) => s.id === form.get("stage_id"));
  if (!stage) return fail(back, "Etapa inexistente.");
  if (opp.needs_triage && stage.kind !== "lost") fail(back, "Aguardando triagem da gestão (carteira protegida).");
  if (stage.kind !== "lost" && opp.company_id && await isProtected(ctx.supabase, ctx.workspace.id, opp.company_id)) {
    fail(back, "Conta protegida: só é possível encerrar como perda sem exceção vigente.");
  }
  let reason: string | undefined;
  if (stage.kind === "lost") {
    const preset = LOSS_REASONS.find((r) => r === form.get("loss_reason"));
    const extra = String(form.get("loss_detail") ?? "").trim().slice(0, 500);
    reason = [preset, extra].filter(Boolean).join(": ");
    if (!reason) fail(back, "Informe o motivo da perda.");
  }
  let problem = false;
  try {
    await moveStage(ctx.supabase, adminClient(), ctx.workspace.id, id, stage.name, reason);
  } catch (e) {
    console.error(e);
    problem = true;
  }
  if (problem) fail(back, "Não foi possível mudar a etapa.");
  // "Cotação" e "Proposta enviada" são conferidas no avanço: a cadência de proposta continua.
  if (stage.kind === "won" || stage.kind === "lost" || stage.id === stageByKey(stages, "negotiation")?.id) {
    await stopEnrollments(ctx.supabase, ctx.workspace.id, { opportunityId: id }, `Etapa: ${stage.name}`);
  }
  done(back, "Etapa atualizada.");
}

export async function updateOpportunity(form: FormData) {
  const { ctx, id, path } = await target(form);
  const v = parse(detailSchema, form, path);
  if (v.owner_id && !(await commercialMembers(ctx.workspace.id)).some((m) => m.userId === v.owner_id)) {
    fail(path, "Responsável inválido.");
  }
  const { data, error } = await ctx.supabase.from("opportunities").update({
    title: v.title, owner_id: v.owner_id ?? null, contact_id: v.contact_id ?? null,
    desired_delivery: v.desired_delivery ?? null, approach_by: v.approach_by ?? null,
    next_action: v.next_action ?? null, next_action_at: deadline(v.next_action_at, ctx.workspace.timezone, path),
  }).eq("workspace_id", ctx.workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(path, "Não foi possível salvar.");
  await rescore(ctx.supabase, ctx.workspace.id, [id]);
  done(path, "Oportunidade atualizada.");
}

/** first_origin nunca muda; a origem fixada é correção da gestão, auditada. */
export async function pinOrigin(form: FormData) {
  const { ctx, id, opp, path } = await target(form);
  if (ctx.role === "sales") fail(path, "Só a gestão altera a origem fixada.");
  const channel = CHANNELS.find((c) => c === form.get("channel"));
  if (!channel) return fail(path, "Origem inválida.");
  const previous = opp.attributed_origin as Record<string, unknown>;
  if (previous?.channel === channel) done(path, "Origem mantida.");
  const { data, error } = await ctx.supabase.from("opportunities").update({ attributed_origin: { channel } })
    .eq("workspace_id", ctx.workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(path, "Não foi possível salvar.");
  await audit(ctx, "pin_origin", "opportunities", id, { de: previous, para: { channel } });
  done(path, "Origem fixada atualizada.");
}

export async function saveViability(form: FormData) {
  const { ctx, id, path } = await target(form);
  const v = parse(viabilitySchema, form, path);
  const note = `${v.verdict}: ${v.justification}`;
  const { data, error } = await ctx.supabase.from("opportunities").update({ viability_note: note })
    .eq("workspace_id", ctx.workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(path, "Não foi possível salvar.");
  await ctx.supabase.from("activities").insert({ workspace_id: ctx.workspace.id, opportunity_id: id, kind: "viability", body: note });
  await rescore(ctx.supabase, ctx.workspace.id, [id]);
  done(path, "Viabilidade registrada.");
}

export async function logActivity(form: FormData) {
  const { ctx, id, opp, path } = await target(form);
  const v = parse(logSchema, form, path);
  if (opp.needs_triage && v.kind === "contact_manual") fail(path, "Aguardando triagem: não registre contato comercial ainda.");
  if (v.kind === "contact_manual" && opp.company_id && await isProtected(ctx.supabase, ctx.workspace.id, opp.company_id)) {
    fail(path, "Conta protegida: contato bloqueado sem exceção vigente.");
  }
  const nextAt = deadline(v.next_action_at, ctx.workspace.timezone, path);
  if (v.kind === "contact_manual") {
    await registerContact(ctx.supabase, ctx.workspace.id, id, v.body);
  } else {
    const { error } = await ctx.supabase.from("activities")
      .insert({ workspace_id: ctx.workspace.id, opportunity_id: id, kind: v.kind, body: v.body });
    if (error) fail(path, "Não foi possível registrar.");
    if (v.kind === "return_manual") await stopEnrollments(ctx.supabase, ctx.workspace.id, { opportunityId: id }, "Houve resposta");
  }
  if (nextAt || v.next_action) {
    const patch = { ...(nextAt && { next_action_at: nextAt }), ...(v.next_action && { next_action: v.next_action }) };
    const r = await ctx.supabase.from("opportunities").update(patch).eq("workspace_id", ctx.workspace.id).eq("id", id);
    if (r.error) fail(path, "Registro salvo, mas o prazo de retorno não.");
  }
  done(path, "Registro salvo.");
}

export async function addTask(form: FormData) {
  const { ctx, id, path } = await target(form);
  const title = String(form.get("title") ?? "").trim().slice(0, 200);
  if (!title) fail(path, "Informe a tarefa.");
  const due = deadline(String(form.get("due_at") ?? "") || undefined, ctx.workspace.timezone, path);
  const { error } = await ctx.supabase.from("tasks").insert({
    workspace_id: ctx.workspace.id, opportunity_id: id, title, due_at: due, assignee_id: ctx.user.id,
  });
  if (error) fail(path, "Não foi possível criar a tarefa.");
  done(path, "Tarefa criada.");
}

export async function toggleTask(form: FormData) {
  const { ctx, id, path } = await target(form);
  const taskId = uuid.parse(form.get("task_id"));
  const { error } = await ctx.supabase.from("tasks")
    .update({ done_at: form.get("done") === "1" ? new Date().toISOString() : null })
    .eq("workspace_id", ctx.workspace.id).eq("opportunity_id", id).eq("id", taskId);
  if (error) fail(path, "Não foi possível atualizar a tarefa.");
  done(path, "Tarefa atualizada.");
}

/** Passo 1 do envio direto: devolve o caminho e o token para o navegador mandar o arquivo ao Storage. */
export async function prepareAttachmentUpload(form: FormData) {
  const { ctx, id } = await target(form);
  return signUpload(adminClient(), {
    workspaceId: ctx.workspace.id, folder: "opportunities", ownerId: id, type: String(form.get("type") ?? ""),
    size: Number(form.get("size")), maxBytes: MAX_FILE_BYTES, allowed: ALL_MIMES,
  });
}

/** Passo 2: confere o arquivo já gravado e registra o anexo. */
export async function uploadAttachment(form: FormData) {
  const { ctx, id, path } = await target(form);
  const stored = String(form.get("path") ?? "");
  if (!isUploadPath(stored, ctx.workspace.id, "opportunities", id)) return fail(path, "Envio inválido.");
  const admin = adminClient();
  const checked = await inspectUpload(admin, stored, MAX_FILE_BYTES);
  if ("error" in checked) return fail(path, checked.error);
  const { error } = await ctx.supabase.from("attachments").insert({
    workspace_id: ctx.workspace.id, opportunity_id: id, storage_path: stored,
    file_name: safeName(String(form.get("file_name") ?? ""), checked.mime), mime_type: checked.mime, size_bytes: checked.size,
  });
  if (error) {
    await admin.storage.from("private-files").remove([stored]);
    fail(path, "Não foi possível registrar o anexo.");
  }
  done(path, "Anexo enviado.");
}

/** Abre o wa.me com o rascunho. Registra o clique; não significa que a mensagem foi enviada. */
export async function openWhatsApp(form: FormData) {
  const { ctx, id, opp, path } = await target(form);
  const draft = String(form.get("draft") ?? "").trim().slice(0, 1500);
  if (!draft) fail(path, "Escreva o rascunho.");
  if (opp.needs_triage) fail(path, "Aguardando triagem da gestão (carteira protegida).");
  if (opp.company_id && await isProtected(ctx.supabase, ctx.workspace.id, opp.company_id)) {
    fail(path, "Conta protegida: contato bloqueado sem exceção vigente.");
  }
  const contactId = uuid.safeParse(form.get("contact_id"));
  if (!contactId.success) return fail(path, "Escolha um contato.");
  const { data: contact } = await ctx.supabase.from("contacts").select("id,company_id,phone,whatsapp_permission")
    .eq("workspace_id", ctx.workspace.id).eq("id", contactId.data).maybeSingle();
  if (!contact || (contact.id !== opp.contact_id && (!opp.company_id || contact.company_id !== opp.company_id))) {
    return fail(path, "Contato inválido para esta oportunidade.");
  }
  const full = await loadContext(ctx.supabase, ctx.workspace.id, id, contact.id);
  const person = full.contacts.find((c) => c.id === contact.id);
  if (!person) return fail(path, "Contato inválido para esta oportunidade.");
  const block = channelBlock("whatsapp", person, full.suppressions, purposeOf(full));
  if (block) fail(path, `WhatsApp recusado: ${block}.`);
  const { error } = await ctx.supabase.from("activities").insert({
    workspace_id: ctx.workspace.id, opportunity_id: id, kind: "whatsapp_click",
    body: `Abriu o WhatsApp com rascunho (envio não confirmado): ${draft}`,
  });
  if (error) fail(path, "Não foi possível registrar o clique.");
  redirect(waLink(person.phone!, draft));
}

/** Triagem de pedido espontâneo de conta protegida: liberar com exceção ou encerrar. */
export async function decideTriage(form: FormData) {
  const ctx = await requireContext(["owner", "commercial_manager"]);
  const path = "/funil/triagem";
  const id = uuid.parse(form.get("id"));
  const opp = await load(ctx, id);
  if (!opp.needs_triage) fail(path, "Triagem já resolvida.");
  const clear = () => ctx.supabase.from("opportunities").update({ needs_triage: false })
    .eq("workspace_id", ctx.workspace.id).eq("id", id).select("id");

  if (form.get("decision") === "release") {
    const v = exceptionSchema.safeParse({ company_id: opp.company_id, justification: form.get("justification"), days: form.get("days") });
    if (!v.success) return fail(path, v.error.issues[0].message);
    const { error } = await ctx.supabase.from("protection_exceptions").insert({
      workspace_id: ctx.workspace.id, company_id: v.data.company_id, justification: v.data.justification,
      expires_at: new Date(Date.now() + v.data.days * 86_400_000).toISOString(),
    });
    if (error) fail(path, "Não foi possível registrar a exceção.");
    const r = await clear();
    if (r.error || !r.data?.length) fail(path, "Exceção registrada, mas a triagem não foi encerrada.");
    await rescore(ctx.supabase, ctx.workspace.id, [id]);
    await audit(ctx, "triage_release", "opportunities", id, { justificativa: v.data.justification, dias: v.data.days });
    done(path, "Atendimento liberado com exceção registrada.");
  }

  const justification = String(form.get("justification") ?? "").trim().slice(0, 500);
  if (justification.length < 10) fail(path, "Justificativa com no mínimo 10 caracteres.");
  const lost = (await ensureStages(ctx.supabase, ctx.workspace.id)).find((s) => s.kind === "lost");
  if (!lost) return fail(path, "Funil sem etapa de perda.");
  let problem = false;
  try {
    await moveStage(ctx.supabase, adminClient(), ctx.workspace.id, id, lost.name, `Carteira protegida: ${justification}`);
  } catch (e) {
    console.error(e);
    problem = true;
  }
  if (problem) fail(path, "Não foi possível encerrar.");
  await clear();
  await audit(ctx, "triage_close", "opportunities", id, { justificativa: justification });
  done(path, "Pedido encerrado.");
}
