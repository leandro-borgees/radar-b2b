/**
 * Bloqueio, custo e tempo por agente e por Skill, só com o que foi registrado. O fiscal não grava o que
 * aprova, então os achados dele não dão taxa: o bloqueio aqui vem das ferramentas recusadas pela política
 * (agentes) e das execuções recusadas pelo contrato (Skills). Custo em micro-US$; sem registro, nulo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { agentDef } from "@/modules/agents/registry";
import { MIN_SAMPLE } from "@/modules/learning/stats";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { median } from "@/modules/reports/metrics";
import { missingTable } from "@/modules/reports/sales";

export const PERFORMANCE_DAYS = 90;
/** Mensagens de `denial` (registry): o resto das falhas é erro técnico, não bloqueio. */
const REFUSAL = /^(Ferramenta não permitida|Ferramenta desativada|Autonomia atual não permite|Ação externa exige)/;

type Run = { id: string; task_id: string; agent: string; status: string; cost_micros: number | null; source: string; started_at: string; finished_at: string | null };

/** Custo e duração só do que foi medido: execução por regras não tem custo; IA sem preço fica à parte. */
function measures(runs: Run[]) {
  const priced = runs.filter((r) => r.cost_micros !== null);
  const spans = runs.filter((r) => r.finished_at).map((r) => (Date.parse(String(r.finished_at)) - Date.parse(String(r.started_at))) / 1000);
  return {
    costMicros: priced.length ? priced.reduce((t, r) => t + Number(r.cost_micros), 0) : null,
    unpriced: runs.filter((r) => r.source === "ai" && r.cost_micros === null).length,
    medianSeconds: median(spans), timed: spans.length,
  };
}
/** Sem amostra mínima não há taxa, só a contagem. */
const ratio = (part: number, total: number) => (total >= MIN_SAMPLE ? part / total : null);

export async function performance(db: SupabaseClient, ws: string, now = new Date()) {
  const since = new Date(now.getTime() - PERFORMANCE_DAYS * 86_400_000).toISOString();
  const rows = async <T>(table: string, cols: string, column: string) => {
    try {
      return await fetchAll<T>((a, b) => db.from(table).select(cols).eq("workspace_id", ws).gte(column, since).order("id").range(a, b));
    } catch (e) {
      if (missingTable(e as Error)) return [] as T[];
      throw e;
    }
  };
  const runs = await rows<Run>("agent_runs", "id,task_id,agent,status,cost_micros,source,started_at,finished_at", "started_at");
  const calls = await rows<{ run_id: string; ok: boolean; detail: string | null }>("tool_calls", "run_id,ok,detail", "created_at");
  const agentOfRun = new Map(runs.map((r) => [r.id, r.agent]));
  const agents = [...new Set(runs.map((r) => r.agent))].map((key) => {
    const mine = runs.filter((r) => r.agent === key), tools = calls.filter((c) => agentOfRun.get(c.run_id) === key);
    const refused = tools.filter((c) => !c.ok && REFUSAL.test(c.detail ?? "")).length;
    return { key, label: agentDef(key)?.label ?? key, runs: mine.length, errors: mine.filter((r) => r.status === "error").length,
      calls: tools.length, blocked: refused, blockRate: ratio(refused, tools.length), ...measures(mine) };
  }).sort((a, b) => b.runs - a.runs);

  // Simulação (dry_run) não conta.
  const skillRuns = (await rows<{ skill_id: string; task_id: string | null; status: string; dry_run: boolean }>(
    "skill_runs", "skill_id,task_id,status,dry_run", "created_at")).filter((r) => !r.dry_run);
  const slugs = new Map((skillRuns.length ? await fetchAll<{ id: string; slug: string }>((a, b) =>
    db.from("skills").select("id,slug").eq("workspace_id", ws).order("id").range(a, b)) : []).map((s) => [s.id, s.slug]));
  // A tarefa pode ter começado antes do período: busca pelo id, cada uma contada uma vez.
  const byTask: Run[] = [];
  for (const part of chunks([...new Set(skillRuns.flatMap((r) => r.task_id ?? []))])) {
    byTask.push(...await fetchAll<Run>((a, b) => db.from("agent_runs").select("id,task_id,agent,status,cost_micros,source,started_at,finished_at")
      .eq("workspace_id", ws).in("task_id", part).order("id").range(a, b)));
  }
  const skills = [...new Set(skillRuns.map((r) => r.skill_id))].map((id) => {
    const mine = skillRuns.filter((r) => r.skill_id === id), tasks = new Set(mine.flatMap((r) => r.task_id ?? []));
    const blocked = mine.filter((r) => r.status === "rejected").length;
    return { key: id, label: slugs.get(id) ?? id, runs: mine.length, errors: mine.filter((r) => r.status === "failed").length,
      blocked, blockRate: ratio(blocked, mine.length), ...measures(byTask.filter((r) => tasks.has(r.task_id))) };
  }).sort((a, b) => b.runs - a.runs);
  return { agents, skills };
}
export type Performance = Awaited<ReturnType<typeof performance>>;
