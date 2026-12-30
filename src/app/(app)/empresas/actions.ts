"use server";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { createTask } from "@/modules/agents/runtime";
import { DEPARTMENT_LABEL, normalizeEmail, type Department } from "@/modules/contacts/classify";
import { revalidate } from "@/modules/contacts/find";
import { BATCH_MAX, queueContactSearch } from "@/modules/contacts/jobs";
import {
  addDecisionMaker, classifyManual, editContact, reviewContact, suppressContact, VERDICTS, type Verdict,
} from "@/modules/contacts/review";
import { hasSuppression } from "@/modules/contacts/suppression";
import { companySchema, contactSchema, opportunitySchema, permissionSchema, uuid } from "@/modules/crm/schemas";
import { audit, parse } from "@/modules/crm/server";
import { createOpportunity, isProtected, upsertCompany, upsertContact } from "@/modules/crm/service";
import { phoneE164 } from "@/lib/format";
import { SOURCE, lookupMany } from "@/modules/prospecting/receita";
import { registerCompanies } from "@/modules/prospecting/register";
import { ZONES } from "@/modules/prospecting/zones";
import { stopSequences } from "@/modules/whatsapp/sequences";

export async function searchContacts() {
  const { workspace } = await requireContext(COMMERCIAL);
  let queued = 0, problem = "";
  try { queued = await queueContactSearch(adminClient(), workspace.id); } catch (e) { console.error("busca de contatos", e); problem = "Não foi possível iniciar a busca."; }
  if (problem) fail("/empresas", problem);
  done("/empresas", queued ? `Busca pedida para ${queued} empresa(s), no máximo ${BATCH_MAX} por vez. Os contatos aparecem aos poucos; atualize a página.`
    : "Nenhuma empresa para buscar agora: já têm contato aproveitável, foram tentadas há menos de 30 dias ou estão na fila.");
}

export async function enrichCompany(form: FormData) {
  const { supabase, workspace, user, role } = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const path = `/empresas/${id}`;
  const { data: company } = await supabase.from("companies").select("name").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!company) return fail(path, "Empresa não encontrada.");
  if (role === "sales" && await isProtected(supabase, workspace.id, id)) fail(path, "Conta protegida: fale com a gestão comercial.");
  let problem = "";
  try {
    await createTask(adminClient(), workspace.id, {
      agent: "enrichment", kind: "enrichment.company", title: `Enriquecer ${company.name}`, input: { companyId: id },
      dedupeKey: `enrich:${id}:${new Date().toISOString().slice(0, 16)}`, createdBy: user.id,
    });
  } catch (e) { console.error("enriquecimento", e); problem = "Não foi possível pedir a busca."; }
  if (problem) fail(path, problem);
  done(path, "Busca pedida ao agente de enriquecimento. Atualize a página em alguns minutos.");
}

export async function revalidateCompany(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  let changed = 0, problem = "";
  try { changed = await revalidate(supabase, workspace.id, id); }
  catch (e) { console.error("validação técnica", e); problem = "Não foi possível validar agora."; }
  if (problem) fail(`/empresas/${id}`, problem);
  done(`/empresas/${id}`, `Validação técnica concluída: ${changed} contato(s) com estado atualizado. Ela não confirma que o contato é da empresa.`);
}

/** Completa só campos vazios com a base pública do CNPJ. CPF nunca é enviado. */
export async function refreshFromRegistry(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const path = `/empresas/${id}`;
  const { data: c } = await ctx.supabase.from("companies").select("document").eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle();
  if (!c?.document || !/^\d{14}$/.test(c.document)) fail(path, "É preciso um CNPJ de 14 dígitos para consultar a base pública.");
  const [found] = await lookupMany([c!.document as string], {}, 20_000);
  if (!found.ok) return fail(path, found.reason);
  const [r] = await registerCompanies(ctx.supabase, ctx.workspace.id, [found.company]);
  if (r.outcome === "protected") fail(path, "Conta protegida: fale com a gestão comercial.");
  if (r.outcome === "error") fail(path, "Não foi possível salvar os dados.");
  if (r.outcome === "completed") await audit(ctx, "company.enriched", "companies", id, { source: SOURCE, queried_at: new Date().toISOString() });
  done(path, r.outcome === "completed" ? "Campos vazios completados pela base pública." : "Nada novo na base pública.");
}

const optional = (form: FormData, key: string, max = 120) => String(form.get(key) ?? "").trim().slice(0, max) || null;

export async function updateProfile(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const path = `/empresas/${id}`;
  if (ctx.role === "sales" && await isProtected(ctx.supabase, ctx.workspace.id, id)) fail(path, "Conta protegida: só a gestão comercial altera o cadastro.");
  const cnae = (optional(form, "cnae") ?? "").replace(/\D/g, "") || null;
  if (cnae && cnae.length !== 7) fail(path, "O ramo da empresa tem 7 dígitos.");
  const site = optional(form, "site_url", 300);
  if (site && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(site)) fail(path, "O site deve começar com http ou https.");
  const units = optional(form, "units");
  if (units && !/^\d{1,6}$/.test(units)) fail(path, "Unidades deve ser um número inteiro.");
  const zone = optional(form, "zone");
  const { data, error } = await ctx.supabase.from("companies").update({
    trade_name: optional(form, "trade_name"), segment: optional(form, "segment"), cnae, site_url: site,
    neighborhood: optional(form, "neighborhood"), zone: zone && zone in ZONES ? zone : null,
    size_band: optional(form, "size_band"), units: units ? Number(units) : null,
  }).eq("workspace_id", ctx.workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(path, "Não foi possível salvar.");
  done(path, "Perfil atualizado.");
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
  await classifyManual(supabase, workspace.id, r.id,
    { email: v.email ?? null, phone: v.phone ?? null, source: v.source, jobTitle: v.job_title });
  done(back, "Contato cadastrado.");
}

export async function updateContact(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const path = `/empresas/contatos/${id}`;
  const v = parse(contactSchema, form, path);
  const r = await editContact(supabase, workspace.id, id, {
    name: v.name, job_title: v.job_title ?? null, email: v.email ?? null, phone: v.phone ?? null, source: v.source,
  });
  if (!r.ok) fail(path, r.code === "23505" ? "Outro contato já usa este telefone." : "Não foi possível salvar.");
  done(path, "Contato atualizado.");
}

/** Volta para a tela de revisão ou para o contato; nunca para um endereço vindo do formulário. */
const reviewPath = (form: FormData, id: string) => (form.get("from") === "qualidade" ? "/empresas/qualidade" : `/empresas/contatos/${id}`);

export async function review(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const verdict = String(form.get("verdict")) as Verdict;
  const path = reviewPath(form, id);
  if (!(verdict in VERDICTS)) fail(path, "Escolha um resultado.");
  if (!await reviewContact(ctx.supabase, ctx.workspace.id, id, verdict)) fail(path, "Não foi possível registrar.");
  await audit(ctx, "contact.reviewed", "contacts", id, { resultado: verdict });
  done(path, "Revisão registrada.");
}

export async function createDecisionMaker(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const companyId = uuid.parse(form.get("company_id"));
  const path = `/empresas/${companyId}`;
  const rawEmail = optional(form, "email", 200), rawPhone = optional(form, "phone", 30);
  const email = normalizeEmail(rawEmail), phone = rawPhone ? phoneE164(rawPhone) : null;
  if (rawEmail && !email) fail(path, "E-mail inválido.");
  if (rawPhone && !phone) fail(path, "Telefone inválido: informe DDD e número.");
  const department = optional(form, "department");
  const r = await addDecisionMaker(supabase, workspace.id, companyId, {
    name: optional(form, "name") ?? "", jobTitle: optional(form, "job_title", 80) ?? "", sourceUrl: optional(form, "source_url", 500) ?? "",
    department: department && department in DEPARTMENT_LABEL ? department as Department : null, email, phone,
  });
  if ("problem" in r) return fail(path, r.problem);
  done(`/empresas/contatos/${r.id}`, "Decisor registrado com a fonte informada.");
}

export async function suppressChannel(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const path = `/empresas/contatos/${id}`;
  const channel = z.enum(["email", "phone", "whatsapp"]).safeParse(form.get("channel"));
  const reason = optional(form, "reason", 200);
  if (!channel.success || !reason) return fail(path, "Informe o canal e o motivo.");
  if (!await suppressContact(ctx.supabase, ctx.workspace.id, id, channel.data, reason)) fail(path, "O contato não tem esse canal.");
  await audit(ctx, "contact.suppressed", "contacts", id, { canal: channel.data, motivo: reason });
  if (channel.data === "whatsapp") await stopSequences(adminClient(), ctx.workspace.id, { contactId: id }, "opted_out");
  done(path, "Supressão registrada. Ela não pode ser desfeita pela tela.");
}

export async function setPermission(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const path = `/empresas/contatos/${id}`;
  const v = parse(permissionSchema, form, path);
  const { data: current } = await ctx.supabase.from("contacts").select("whatsapp_permission,phone")
    .eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle();
  if (!current) return fail(path, "Contato não encontrado.");
  if (current.whatsapp_permission === "opted_out" && v.permission !== "opted_out" && ctx.role === "sales") {
    fail(path, "Só a gestão comercial reativa um contato descadastrado.");
  }
  if ((v.permission === "transactional" || v.permission === "marketing") && current.phone
    && await hasSuppression(ctx.supabase, ctx.workspace.id, "whatsapp", current.phone)) {
    fail(path, "Este número está na lista de supressão: não é possível registrar permissão.");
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
