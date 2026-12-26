"use server";
import { promptGuidance } from "@/modules/learning/texts";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { today } from "@/lib/format";
import { aiDeps } from "@/modules/ai/service";
import { createTask } from "@/modules/agents/runtime";
import { must, text } from "@/modules/sales/db";
import { CATEGORIES, ELIGIBILITY, parseTerms, requirementsOf, documentsOf, STATUSES, unknownsOf, type Requirement } from "@/modules/tenders/rules";
import { loadTender, refreshTender, TERMS_KEY, toOpportunity } from "@/modules/tenders/service";
import { summarizeTender } from "@/modules/tenders/summary";

const LIST = "/licitacoes";
const path = (form: FormData) => `${LIST}/${encodeURIComponent(text(form, "id"))}`;

export async function saveTerms(form: FormData) {
  const { workspace } = await requireContext(["owner", "commercial_manager"]);
  const terms = parseTerms(text(form, "terms"));
  if (!terms.length) fail(LIST, "Informe ao menos um termo com 3 letras ou mais.");
  const { error } = await adminClient().from("agent_memory").upsert(
    { workspace_id: workspace.id, agent: "tenders", key: TERMS_KEY, value: terms, source: "configuração", updated_at: new Date().toISOString() },
    { onConflict: "workspace_id,agent,key" });
  if (error) fail(LIST, "Não foi possível salvar os termos.");
  done(LIST, `${terms.length} termo(s) salvos.`);
}

export async function searchNow() {
  return requestSearch("tenders.scan", "Buscar editais no PNCP");
}

export async function searchFollowups() {
  return requestSearch("tenders.followup", "Buscar PCA, atas e contratos no PNCP");
}

async function requestSearch(kind: string, title: string) {
  // Pedido direto libera o agente mesmo desligado: só a gestão.
  const { workspace, user } = await requireContext(["owner", "commercial_manager"]);
  try {
    await createTask(adminClient(), workspace.id, {
      agent: "tenders", kind, title, createdBy: user.id,
      dedupeKey: `${kind}:manual:${today(workspace.timezone)}:${Math.floor(Date.now() / 300_000)}`,
    });
  } catch {
    fail(LIST, "Não foi possível iniciar a busca.");
  }
  done(LIST, "Busca solicitada. Acompanhe em Agentes; os resultados aparecem aqui.");
}

export async function refresh(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = path(form);
  let result;
  try {
    result = await refreshTender(supabase, workspace.id, text(form, "id"));
  } catch (e) {
    fail(back, e instanceof Error ? e.message : "Falha ao consultar o PNCP.");
  }
  done(back, `PNCP consultado: ${result!.items} item(ns), ${result!.documents} documento(s), ${result!.changes} alteração(ões).`);
}

export async function setStatus(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = path(form), status = text(form, "status"), eligibility = text(form, "eligibility"), note = text(form, "note");
  if (!(status in STATUSES) || !(eligibility in ELIGIBILITY)) fail(back, "Valor inválido.");
  const t = await loadTender(supabase, workspace.id, text(form, "id"));
  if (!t) fail(LIST, "Edital inexistente.");
  if (eligibility === "verified" && t!.eligibility !== "verified" && note.length < 10) {
    fail(back, "Para marcar como verificada, descreva o que você conferiu (documentos, requisitos, capacidade).");
  }
  const requirements = !note ? t!.requirements : [...(Array.isArray(t!.requirements) ? t!.requirements : []), {
    type: "requirement", category: "risco", text: `Conferência de elegibilidade: ${note.slice(0, 500)}`, ref: "registro do operador", quote: null, by: "person",
  } satisfies Requirement];
  // Cliente do usuário: o banco grava quem verificou.
  await must(supabase.from("public_tenders").update({ status, eligibility, requirements, updated_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id).eq("id", t!.id).select("id"), back);
  done(back, "Situação salva.");
}

export async function addRequirement(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = path(form), category = text(form, "category"), body = text(form, "text"), ref = text(form, "ref");
  if (!(category in CATEGORIES) || !body || !ref) fail(back, "Informe tipo, requisito e o documento de referência.");
  const t = await loadTender(supabase, workspace.id, text(form, "id"));
  if (!t) fail(LIST, "Edital inexistente.");
  const requirements = [...(Array.isArray(t!.requirements) ? t!.requirements : []), {
    type: "requirement", category: category as Requirement["category"], text: body.slice(0, 500), ref: ref.slice(0, 200), quote: null, by: "person",
  } satisfies Requirement];
  await must(supabase.from("public_tenders").update({ requirements, unknowns: unknownsOf({ ...t!, requirements }) })
    .eq("workspace_id", workspace.id).eq("id", t!.id).select("id"), back);
  done(back, "Requisito registrado.");
}

export async function summarize(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = path(form), excerpt = text(form, "excerpt").slice(0, 7000), document = text(form, "document");
  if (excerpt && !document) fail(back, "Informe de qual documento é o trecho colado.");
  const t = await loadTender(supabase, workspace.id, text(form, "id"));
  if (!t) fail(LIST, "Edital inexistente.");
  const ref = excerpt ? document.slice(0, 200) : "dados publicados no PNCP";
  const result = await summarizeTender(aiDeps(workspace.id, { tier: "standard", agent: "tenders" }), t!, excerpt, ref,
    await promptGuidance(supabase, workspace.id, "tenders"));
  if ("error" in result) fail(back, `Resumo não gerado: ${result.error}.`);
  const ok = result as Extract<typeof result, { summary: string }>;
  const requirements = [...documentsOf(t!.requirements),
    ...requirementsOf(t!.requirements).filter((r) => !(r.by === "ai" && r.ref === ref)), ...ok.requirements];
  await must(supabase.from("public_tenders").update({ summary: ok.summary, requirements, unknowns: unknownsOf({ ...t!, requirements }) })
    .eq("workspace_id", workspace.id).eq("id", t!.id).select("id"), back);
  done(back, `Resumo gerado com ${ok.requirements.length} requisito(s) com trecho conferido. Confira no documento original.`);
}

export async function makeOpportunity(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = path(form);
  let result;
  try {
    result = await toOpportunity(supabase, workspace.id, text(form, "id"));
  } catch (e) {
    fail(back, e instanceof Error ? e.message : "Não foi possível criar a oportunidade.");
  }
  if ("blocked" in result!) fail(back, "Este órgão está em carteira protegida.");
  done(back, "Oportunidade no funil, com tarefa de análise. Nenhuma proposta foi enviada.");
}
