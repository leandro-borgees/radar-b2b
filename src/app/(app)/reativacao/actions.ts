"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { hasCommitment } from "@/modules/ai/mask";
import { assist } from "@/modules/ai/service";
import { TASKS, type Product, type TaskName } from "@/modules/ai/tasks";
import { reactivationKey, startSequenceFn } from "@/modules/reactivation/automation";
import { buildQueue } from "@/modules/reactivation/queue";
import { describeItem, duplicateQuote, loadOrders } from "@/modules/reactivation/service";

const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const message = (e: unknown) => (e instanceof Error ? e.message : "Falha inesperada.");
const uuid = (v: string) => (/^[0-9a-f-]{36}$/i.test(v) ? v : "00000000-0000-0000-0000-000000000000");

export async function saveDraft(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const companyId = uuid(text(form, "company"));
  const path = `/reativacao/${companyId}`, body = text(form, "body").slice(0, 2000);
  if (!body) fail(path, "Escreva o rascunho antes de salvar.");
  const { error } = await supabase.from("reactivation_drafts").upsert(
    { workspace_id: workspace.id, company_id: companyId, body, updated_at: new Date().toISOString() },
    { onConflict: "workspace_id,company_id" });
  if (error) fail(path, `Não foi possível salvar (a tabela pendente foi aplicada?): ${error.message}`);
  done(path, "Rascunho salvo.");
}

export async function duplicate(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const companyId = uuid(text(form, "company")), path = `/reativacao/${companyId}`;
  let problem = "";
  try {
    // Reavalia o bloqueio no servidor: a tela pode estar desatualizada.
    const item = buildQueue(await loadOrders(supabase, workspace.id, companyId))[0];
    if (!item) throw new Error("Sem histórico.");
    const info = await describeItem(supabase, adminClient(), workspace.id, item);
    if (!info.manual) throw new Error(info.why ?? "Abordagem bloqueada.");
    await duplicateQuote(supabase, workspace.id, companyId, uuid(text(form, "version")), workspace.timezone);
  } catch (e) { problem = message(e); }
  if (problem) fail(path, problem);
  done(path, "Nova cotação criada em rascunho. Confira preço, estoque, prazo e validade em Cotações.");
}

export async function startAutomation(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const companyId = uuid(text(form, "company")), path = `/reativacao/${companyId}`;
  const item = buildQueue(await loadOrders(supabase, workspace.id, companyId))[0];
  if (!item) fail(path, "Sem histórico.");
  const admin = adminClient();
  const info = await describeItem(supabase, admin, workspace.id, item);
  if (!info.automation || !info.contact) fail(path, info.why ?? "Automação não permitida.");
  if (!startSequenceFn) fail(path, "Automação de reativação ainda não integrada.");
  let problem = "";
  try {
    await startSequenceFn!(admin, workspace.id, {
      contactId: info.contact!.id, automationKind: "reactivation",
      dedupeKey: reactivationKey(info.contact!.id, item.last.external_key),
    });
  } catch (e) { problem = message(e); }
  if (problem) fail(path, problem);
  done(path, "Sequência de reativação solicitada.");
}

export type AssistState = { text?: string; notice?: string; source?: "ai" | "rules" };

export async function runAssistant(_prev: AssistState, form: FormData): Promise<AssistState> {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const task = text(form, "task") as TaskName, input = text(form, "input").slice(0, 8000);
  if (!Object.hasOwn(TASKS, task) || !input) return { notice: "Informe o texto e a tarefa." };
  let catalog: Product[] = [];
  if (task === "products") {
    const { data, error } = await supabase.from("products").select("id,name,min_quantity")
      .eq("workspace_id", workspace.id).eq("published", true).eq("available", true).limit(200);
    if (error) return { notice: error.message };
    catalog = data as Product[];
  }
  const r = await assist(workspace.id, task, input, catalog, workspace.brand?.ai_profile);
  const o = r.output;
  const names = new Map(catalog.map((p) => [p.id, p.name]));
  const urgency = { low: "baixa", medium: "média", high: "alta" };
  const out =
    task === "summary" ? o.summary
    : task === "draft" ? o.draft
    : task === "urgency" ? `Urgência ${urgency[o.urgency!]}: ${o.reason}`
    : task === "products" ? (o.suggestions?.map((s) => `${names.get(s.product_id)}: ${s.reason}`).join("\n") || "Nenhum produto do catálogo combinou.")
    : [["Item", o.item], ["Quantidade", o.quantity], ["Data", o.needed_by], ["Cidade", o.city], ["Evento", o.event], ["Faltando", o.missing?.join(", ")]]
        .map(([k, v]) => `${k}: ${v || "não informado"}`).join("\n");
  const warning = task === "draft" && hasCommitment(out ?? "") ? " Atenção: o texto parece citar preço, prazo ou aprovação; revise." : "";
  return { text: out, source: r.source, notice: (r.notice ?? "") + warning };
}
