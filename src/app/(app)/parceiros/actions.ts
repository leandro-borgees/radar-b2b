"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { commercialMembers } from "@/modules/crm/server";
import { isProtected } from "@/modules/crm/service";
import { appendHistory, classify, KINDS, manualKey, POTENTIALS, REVIEW_PREFIX, STATUSES, type CompanyLike } from "@/modules/partnerships/rules";
import { registerSuggestion } from "@/modules/partnerships/service";
import { must, text } from "@/modules/sales/db";

const LIST = "/parceiros";
const path = (form: FormData) => `${LIST}/${encodeURIComponent(text(form, "id"))}`;
const httpUrl = (v: string) => (/^https?:\/\/\S+$/i.test(v) ? v : null);

export async function register(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const { data } = await supabase.from("companies").select("id,name,trade_name,cnae,segment,site_url")
    .eq("workspace_id", workspace.id).eq("id", text(form, "company_id")).maybeSingle();
  const match = data && classify(data as CompanyLike);
  if (!match) fail(LIST, "Empresa sem indicação de parceria no cadastro.");
  const result = await registerSuggestion(supabase, workspace.id, { company: data as CompanyLike, ...match! }, user.email ?? "operador");
  if (result === "protected") fail(LIST, "Empresa em carteira protegida.");
  done(LIST, result === "created" ? "Prospecto registrado." : "Já estava registrado.");
}

export async function createPartner(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const name = text(form, "name"), kind = text(form, "kind"), evidence = text(form, "evidence"), url = text(form, "evidence_url");
  if (name.length < 2 || name.length > 200 || !(kind in KINDS)) fail(LIST, "Informe nome e tipo.");
  if (!evidence) fail(LIST, "Informe de onde veio este parceiro (evidência).");
  if (url && !httpUrl(url)) fail(LIST, "Link inválido.");
  await must(supabase.from("partnerships").insert({
    workspace_id: workspace.id, name, kind, evidence, evidence_url: url || null, dedupe_key: manualKey(name),
    history: appendHistory([], user.email ?? "operador", "Cadastrado manualmente."),
  }).select("id"), LIST);
  done(LIST, "Parceiro cadastrado.");
}

export async function savePartner(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const back = path(form), id = text(form, "id");
  const status = text(form, "status"), potential = text(form, "potential"), recurring = text(form, "recurring");
  const commission = text(form, "commission").replace(",", "."), owner = text(form, "owner_id"), when = text(form, "next_action_at");
  const url = text(form, "evidence_url"), note = text(form, "note");
  if (!(status in STATUSES) || !(potential in POTENTIALS)) fail(back, "Valor inválido.");
  if (commission && !(Number(commission) >= 0 && Number(commission) <= 100)) fail(back, "Comissão entre 0 e 100%.");
  if (url && !httpUrl(url)) fail(back, "Link inválido.");
  if (owner && !(await commercialMembers(workspace.id)).some((m) => m.userId === owner)) fail(back, "Responsável inválido.");
  const { data: old } = await supabase.from("partnerships").select("status,potential,commission_bps,proposal,terms,owner_id,history")
    .eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!old) fail(LIST, "Parceiro inexistente.");
  const patch = {
    status, potential, recurring: recurring === "" ? null : recurring === "yes",
    area: text(form, "area") || null, proposal: text(form, "proposal") || null, terms: text(form, "terms") || null,
    commission_bps: commission ? Math.round(Number(commission) * 100) : null,
    owner_id: owner || null, next_action: text(form, "next_action") || null,
    next_action_at: when ? `${when}T12:00:00-03:00` : null,
    evidence: text(form, "evidence") || null, evidence_url: url || null,
  };
  const changed = [
    old!.status !== status && `situação: ${STATUSES[status as keyof typeof STATUSES]}`,
    old!.potential !== potential && `potencial: ${POTENTIALS[potential as keyof typeof POTENTIALS]}`,
    old!.commission_bps !== patch.commission_bps && `comissão proposta: ${commission ? `${commission}%` : "removida"} (sem aprovação)`,
    old!.proposal !== patch.proposal && "proposta alterada", old!.terms !== patch.terms && "condições alteradas",
    old!.owner_id !== patch.owner_id && "responsável alterado", note,
  ].filter(Boolean).join("; ");
  await must(supabase.from("partnerships").update({
    ...patch, ...(changed ? { history: appendHistory(old!.history, user.email ?? "operador", changed) } : {}),
  }).eq("workspace_id", workspace.id).eq("id", id).select("id"), back);
  done(back, "Parceiro salvo.");
}

export async function confirmSource(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const back = path(form), id = text(form, "id");
  const { data: old } = await supabase.from("partnerships").select("evidence,history").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!old?.evidence?.startsWith(REVIEW_PREFIX)) fail(back, "Nada a conferir.");
  await must(supabase.from("partnerships").update({
    evidence: old!.evidence!.slice(REVIEW_PREFIX.length), history: appendHistory(old!.history, user.email ?? "operador", "Fonte conferida."),
  }).eq("workspace_id", workspace.id).eq("id", id).select("id"), back);
  done(back, "Fonte marcada como conferida.");
}

export async function approveCommission(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  const back = path(form), id = text(form, "id"), bps = Number(text(form, "bps"));
  const { data: old } = await supabase.from("partnerships").select("history").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!old || !Number.isInteger(bps)) fail(back, "Nada a aprovar.");
  // Só aprova o percentual que estava na tela; o banco confere o papel.
  await must(supabase.from("partnerships").update({
    commission_approved_by: user.id, history: appendHistory(old!.history, user.email ?? "proprietário", `comissão de ${bps / 100}% aprovada`),
  }).eq("workspace_id", workspace.id).eq("id", id).eq("commission_bps", bps).select("id"), back);
  done(back, "Comissão aprovada.");
}

export async function addReferral(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = path(form);
  const { data: o } = await supabase.from("opportunities").select("id,company_id")
    .eq("workspace_id", workspace.id).eq("id", text(form, "opportunity_id")).maybeSingle();
  if (!o) fail(back, "Escolha a oportunidade indicada.");
  if (o!.company_id && (await isProtected(supabase, workspace.id, o!.company_id))) fail(back, "Conta protegida: conflito com a carteira.");
  await must(supabase.from("partnership_referrals").insert({
    workspace_id: workspace.id, partnership_id: text(form, "id"), opportunity_id: o!.id, note: text(form, "note") || null,
  }).select("id"), back);
  done(back, "Indicação registrada. Nenhuma comissão é gerada automaticamente.");
}
