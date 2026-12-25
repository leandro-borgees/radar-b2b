"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { queueContactSearch } from "@/modules/contacts/jobs";
import { companySchema, contactSchema, opportunitySchema, permissionSchema, uuid } from "@/modules/crm/schemas";
import { audit, parse } from "@/modules/crm/server";
import { createOpportunity, isProtected, upsertCompany, upsertContact } from "@/modules/crm/service";
import { stopSequences } from "@/modules/whatsapp/sequences";

export async function searchContacts() {
  const { workspace } = await requireContext(COMMERCIAL);
  let queued = 0, problem = "";
  try { queued = await queueContactSearch(adminClient(), workspace.id); } catch (e) { console.error("busca de contatos", e); problem = "Não foi possível iniciar a busca."; }
  if (problem) fail("/empresas", problem);
  done("/empresas", queued ? `Busca iniciada para ${queued} empresa(s). Os contatos aparecem aqui aos poucos; atualize a página.`
    : "Nenhuma empresa nova para buscar (cada uma é tentada uma vez por mês).");
}

export async function createCompany(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const v = parse(companySchema, form, "/empresas");
  const r = await upsertCompany(supabase, workspace.id, v);
  if (r.created && v.aliases.length) {
    const { error } = await supabase.from("companies").update({ aliases: v.aliases }).eq("workspace_id", workspace.id).eq("id", r.id);
    if (error) fail(`/empresas/${r.id}`, "Empresa criada, mas os outros nomes não foram salvos.");
  }
  done(`/empresas/${r.id}`, r.created ? "Empresa cadastrada." : "Essa empresa já existia; abrimos o cadastro.");
}

export async function updateCompany(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const path = `/empresas/${id}`;
  const v = parse(companySchema, form, path);
  // Alterar identificadores de conta protegida permitiria contornar a carteira.
  if (ctx.role === "sales" && await isProtected(ctx.supabase, ctx.workspace.id, id)) {
    fail(path, "Conta protegida: só a gestão comercial altera o cadastro.");
  }
  const { data, error } = await ctx.supabase.from("companies").update({
    name: v.name, document: v.document ?? null, domain: v.domain ?? null, city: v.city ?? null,
    state: v.state ?? null, aliases: v.aliases,
  }).eq("workspace_id", ctx.workspace.id).eq("id", id).select("id");
  if (error?.code === "23505") fail(path, "Outra empresa já usa este documento ou domínio.");
  if (error || !data?.length) fail(path, "Não foi possível salvar.");
  done(path, "Empresa atualizada.");
}

export async function createContact(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const companyId = uuid.safeParse(form.get("company_id"));
  const back = companyId.success ? `/empresas/${companyId.data}` : "/empresas/contatos";
  const v = parse(contactSchema, form, back);
  const r = await upsertContact(supabase, workspace.id, {
    name: v.name, phone: v.phone, email: v.email, companyId: v.company_id, source: v.source,
  });
  if (!r.created) done(`/empresas/contatos/${r.id}`, "Já existe um contato com este telefone.");
  if (v.job_title) await supabase.from("contacts").update({ job_title: v.job_title }).eq("workspace_id", workspace.id).eq("id", r.id);
  done(back, "Contato cadastrado.");
}

export async function updateContact(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const path = `/empresas/contatos/${id}`;
  const v = parse(contactSchema, form, path);
  const { data, error } = await supabase.from("contacts").update({
    name: v.name, job_title: v.job_title ?? null, email: v.email ?? null, phone: v.phone ?? null, source: v.source,
  }).eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error?.code === "23505") fail(path, "Outro contato já usa este telefone.");
  if (error || !data?.length) fail(path, "Não foi possível salvar.");
  done(path, "Contato atualizado.");
}

export async function setPermission(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const path = `/empresas/contatos/${id}`;
  const v = parse(permissionSchema, form, path);
  const { data: current } = await ctx.supabase.from("contacts").select("whatsapp_permission")
    .eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle();
  if (!current) return fail(path, "Contato não encontrado.");
  if (current.whatsapp_permission === "opted_out" && v.permission !== "opted_out" && ctx.role === "sales") {
    fail(path, "Só a gestão comercial reativa um contato descadastrado.");
  }
  const { data, error } = await ctx.supabase.from("contacts").update({
    whatsapp_permission: v.permission, permission_source: v.permission_source, permission_at: new Date().toISOString(),
  }).eq("workspace_id", ctx.workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(path, "Não foi possível registrar.");
  await audit(ctx, "whatsapp_permission", "contacts", id,
    { de: current.whatsapp_permission, para: v.permission, origem: v.permission_source });
  if (v.permission === "opted_out") await stopSequences(adminClient(), ctx.workspace.id, { contactId: id }, "opted_out");
  done(path, v.permission === "opted_out" ? "Descadastro registrado." : "Permissão registrada.");
}

export async function newOpportunity(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const companyId = uuid.safeParse(form.get("company_id"));
  const back = companyId.success ? `/empresas/${companyId.data}` : "/funil";
  const v = parse(opportunitySchema, form, back);
  const r = await createOpportunity(supabase, workspace.id, {
    title: v.title, signal: v.signal, signalReason: v.signal_reason, signalQuality: v.signal_quality,
    companyId: v.company_id, contactId: v.contact_id, origin: { channel: v.channel },
    desiredDelivery: v.desired_delivery, approachBy: v.approach_by, inbound: v.inbound === "on",
  });
  if (r.blocked) return fail(back, "Conta protegida: prospecção bloqueada. Se o cliente procurou você, marque essa opção.");
  await supabase.from("opportunities").update({ owner_id: user.id }).eq("workspace_id", workspace.id).eq("id", r.id).is("owner_id", null);
  done(`/funil/${r.id}`, "Oportunidade criada.");
}
