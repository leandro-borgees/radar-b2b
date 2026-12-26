"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { approveExperiment, rollbackExperiment, startExperiment, assignOpportunities, DEFAULT_CONFIG, EXPERIMENT_COLS, measureExperiment, METRIC_LABEL, type Experiment } from "@/modules/learning/experiments";
import { decideChange, proposeChanges, restoreVersion } from "@/modules/learning/suggestions";

const MANAGE = ["owner", "commercial_manager"] as const;
const EXPERIMENTS = "/resultados/experimentos", STRATEGY = "/resultados/estrategia";
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const message = (e: unknown) => (e instanceof Error ? e.message : "Falha inesperada.");

export async function createExperiment(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGE);
  const name = text(form, "name").slice(0, 120), hypothesis = text(form, "hypothesis").slice(0, 1000), metric = text(form, "metric");
  const variants = [...new Set(text(form, "variants").split("\n").map((v) => v.trim().slice(0, 200)).filter(Boolean))];
  const min = Number(text(form, "min_sample"));
  if (!name || !hypothesis || !Object.hasOwn(METRIC_LABEL, metric)) fail(EXPERIMENTS, "Preencha nome, hipótese e métrica.");
  if (variants.length < 2) fail(EXPERIMENTS, "Informe pelo menos duas variantes, uma por linha.");
  if (!Number.isInteger(min) || min < 1) fail(EXPERIMENTS, "Mínimo de amostra inválido.");
  const limit = (k: "days" | "maxAssignments" | "maxOptOutPct", max: number) => {
    const v = Number(text(form, k) || DEFAULT_CONFIG[k]);
    return Number.isInteger(v) && v >= 1 && v <= max ? v : fail(EXPERIMENTS, "Período ou limite inválido.");
  };
  const list = (k: string) => text(form, k).split(",").map((v) => v.trim()).filter(Boolean).slice(0, 20);
  const config = {
    variable: text(form, "variable").slice(0, 200), days: limit("days", 365), maxAssignments: limit("maxAssignments", 100_000),
    maxOptOutPct: limit("maxOptOutPct", 100), segments: list("segments"),
    scoreClasses: form.getAll("scoreClasses").map(String).filter((c) => ["A", "B", "C"].includes(c)),
  };
  const same = await supabase.from("experiments").select("version").eq("workspace_id", workspace.id).eq("name", name)
    .order("version", { ascending: false }).limit(1);
  const { error } = await supabase.from("experiments").insert({
    workspace_id: workspace.id, name, hypothesis, metric, variants, min_sample: min, version: (same.data?.[0]?.version ?? 0) + 1,
    result: { config },
  });
  if (error) fail(EXPERIMENTS, error.message);
  done(EXPERIMENTS, "Experimento criado em rascunho.");
}

export async function runExperiment(form: FormData) {
  const { supabase, workspace, user, role } = await requireContext(MANAGE);
  const step = text(form, "step"), id = text(form, "id");
  const found = await supabase.from("experiments").select(EXPERIMENT_COLS).eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  const e = found.data as Experiment | null;
  if (!e) fail(EXPERIMENTS, "Experimento não encontrado.");
  let note = "", problem = "";
  try {
    const save = async (from: string, patch: object) => {
      const r = await supabase.from("experiments").update(patch).eq("workspace_id", workspace.id).eq("id", id).eq("status", from).select("id");
      if (r.error || !r.data?.length) throw new Error(r.error?.message ?? "O experimento não está nesta situação.");
    };
    const now = new Date().toISOString();
    if (step === "approve" || step === "rollback") {
      if (role !== "owner") throw new Error("Só o proprietário aprova ou reverte um experimento.");
      if (step === "approve") await approveExperiment(supabase, workspace.id, e!, user.id);
      else await rollbackExperiment(supabase, workspace.id, e!, user.id, text(form, "reason"));
      note = step === "approve" ? "Experimento aprovado." : `Revertido: volte a usar a variante de controle "${e!.variants[0]}".`;
    }
    else if (step === "start") { await startExperiment(supabase, workspace.id, e!); note = "Experimento iniciado."; }
    else if (step === "assign") note = `${await assignOpportunities(supabase, workspace.id, e!)} oportunidades atribuídas.`;
    else if (step === "stop") { await save("running", { status: "stopped", ended_at: now }); note = "Experimento interrompido."; }
    else if (step === "conclude") {
      const result = await measureExperiment(supabase, workspace.id, { ...e!, ended_at: now });
      await save("running", { status: "concluded", ended_at: now, // Aprovação, reversão e regras gravadas ficam como estavam.
        result: { ...(e!.result as object | null), ...result, config: (e!.result as { config?: unknown } | null)?.config ?? {} } });
      note = result.verdict;
    } else throw new Error("Ação inválida.");
  } catch (x) { problem = message(x); }
  if (problem) fail(EXPERIMENTS, problem);
  done(EXPERIMENTS, note);
}

export async function generateSuggestions() {
  const { workspace } = await requireContext(MANAGE);
  let note = "", problem = "";
  try {
    const r = await proposeChanges(adminClient(), workspace.id, workspace.timezone, "regras");
    note = `${r.created} sugestões novas (base de ${r.sample} oportunidades em 12 meses).`;
  } catch (e) { problem = message(e); }
  if (problem) fail(STRATEGY, problem);
  done(STRATEGY, note);
}

export async function proposeWeights(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  const settings = await supabase.from("radar_settings").select("score_weights").eq("workspace_id", workspace.id).maybeSingle();
  if (!settings.data) fail(STRATEGY, "Salve primeiro a estratégia em Configurações.");
  const current = settings.data!.score_weights as Record<string, number>;
  const next = Object.fromEntries(Object.keys(current).map((k) => [k, Number(text(form, `w_${k}`))]));
  const reason = text(form, "reason").slice(0, 500);
  if (Object.values(next).some((v) => !Number.isFinite(v) || v < 0 || v > 100) || !reason) fail(STRATEGY, "Informe pesos de 0 a 100 e o motivo.");
  const { error } = await supabase.from("strategy_changes").insert({
    workspace_id: workspace.id, area: "score_weights", before: { score_weights: current }, after: { score_weights: next },
    reason, proposed_by: user.email ?? "proprietário",
  });
  if (error) fail(STRATEGY, error.message);
  done(STRATEGY, "Proposta registrada. Aplique quando quiser.");
}

export async function decide(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  const decision = text(form, "decision");
  if (decision !== "applied" && decision !== "rejected" && decision !== "reverted") fail(STRATEGY, "Decisão inválida.");
  let note = "", problem = "";
  try {
    const r = await decideChange(supabase, workspace.id, text(form, "id"), decision as "applied", user.id);
    note = r.automatic ? "Configuração atualizada." : "Decisão registrada. Nenhuma configuração foi alterada automaticamente.";
  } catch (e) { problem = message(e); }
  if (problem) fail(STRATEGY, problem);
  done(STRATEGY, note);
}

export async function restore(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  let problem = "";
  try { await restoreVersion(supabase, workspace.id, text(form, "id"), user.id, user.email ?? "proprietário"); }
  catch (e) { problem = message(e); }
  if (problem) fail(STRATEGY, problem);
  done(STRATEGY, "Versão restaurada como nova versão vigente.");
}
