/** Leitura das execuções e indicadores. Só depende do contrato: o diretor também usa sem puxar o runtime. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { metrics, runStatus, type ProcessSpec, type RunFacts } from "./contract";

/**
 * Quando a etapa passou a poder ser feita: o fim da última etapa anterior, ou a criação se não depende de nenhuma.
 * null = ainda espera outra, então o prazo dela não começou.
 */
export function readySince(task: { created_at: string | Date; depends_on: string[] | null },
  deps: Map<string, { status: string; finished_at: string | Date | null }>) {
  let at = new Date(task.created_at).getTime();
  for (const id of task.depends_on ?? []) {
    const d = deps.get(id);
    if (!d || d.status !== "done" || !d.finished_at) return null;
    at = Math.max(at, new Date(d.finished_at).getTime());
  }
  return at;
}

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

export type ProcessRow = {
  id: string; slug: string; state: "off" | "active" | "paused"; next_run_at: string | null; activated_at: string | null;
  manual_minutes: number | null; intervention_minutes: number | null; hourly_cost_cents: number | null;
  baseline_source: string | null; baseline_at: string | null;
};
export type VersionRow = {
  id: string; process_id: string; number: number; status: "draft" | "published" | "superseded";
  content: ProcessSpec; content_hash: string; published_at: string | null;
};
export type StepRow = {
  id: string; status: string; title: string; kind: string; agent: string; summary: string | null; error: string | null; attempts: number;
  depends_on: string[]; input: { step?: string; optional?: boolean }; output: Record<string, unknown> | null; created_at: string; finished_at: string | null;
  overdue: boolean;
};

export async function listRuns(db: SupabaseClient, ws: string, processId: string, limit = 20, now = Date.now()) {
  const runs = must(await db.from("process_runs").select("id,version_id,task_id,trigger,dry_run,created_at").eq("workspace_id", ws)
    .eq("process_id", processId).order("created_at", { ascending: false }).limit(limit)) as
    { id: string; version_id: string; task_id: string | null; trigger: string; dry_run: boolean; created_at: string }[];
  const roots = runs.flatMap((r) => (r.task_id ? [r.task_id] : []));
  if (!roots.length) return runs.map((r) => ({ ...r, steps: [] as StepRow[], status: runStatus(null, []), open: true, error: null as string | null }));
  const tasks = must(await db.from("agent_tasks")
    .select("id,parent_task_id,status,title,kind,agent,summary,error,attempts,depends_on,input,output,created_at,finished_at")
    .eq("workspace_id", ws).in("parent_task_id", roots).order("created_at")) as (Omit<StepRow, "overdue"> & { parent_task_id: string })[];
  const rootRows = must(await db.from("agent_tasks").select("id,status,error").eq("workspace_id", ws).in("id", roots)) as
    { id: string; status: string; error: string | null }[];
  const specs = new Map((must(await db.from("process_versions").select("id,content").eq("workspace_id", ws).eq("process_id", processId)) as
    { id: string; content: ProcessSpec }[]).map((v) => [v.id, v.content]));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return runs.map((r) => {
    const root = rootRows.find((t) => t.id === r.task_id);
    const steps: StepRow[] = tasks.filter((t) => t.parent_task_id === r.task_id).map((t) => {
      const hours = specs.get(r.version_id)?.steps.find((s) => s.key === t.input.step)?.deadlineHours;
      const since = readySince(t, byId);
      return { ...t, overdue: Boolean(hours) && since !== null && !["done", "cancelled", "rejected"].includes(t.status)
        && since + hours! * 3600_000 < now };
    });
    // "Aberta" é o que ainda pode produzir efeito, mesmo que outra etapa já tenha falhado.
    const open = root?.status !== "cancelled" && (!root || ["queued", "running"].includes(root.status)
      || steps.some((s) => ["queued", "running", "waiting_approval", "waiting_human"].includes(s.status)));
    return { ...r, steps, status: runStatus(root?.status ?? null, steps), open, error: root?.error ?? null };
  });
}

/** Indicadores das últimas 100 execuções (ou das feitas desde `since`). Duração e custo vêm do registro do runtime. */
export async function processMetrics(db: SupabaseClient, ws: string, process: ProcessRow, since?: Date) {
  const runs = (await listRuns(db, ws, process.id, 100)).filter((r) => !since || new Date(r.created_at) >= since);
  const ids = runs.flatMap((r) => r.steps.map((s) => s.id));
  const logs = ids.length ? must(await db.from("agent_runs").select("task_id,started_at,finished_at,cost_micros,tokens")
    .eq("workspace_id", ws).in("task_id", ids).limit(2000)) as { task_id: string; started_at: string; finished_at: string | null; cost_micros: number | null; tokens: number | null }[] : [];
  const facts: RunFacts[] = runs.map((r) => {
    const mine = logs.filter((l) => r.steps.some((s) => s.id === l.task_id));
    return {
      status: r.status, dryRun: r.dry_run,
      ms: mine.reduce((t, l) => t + (l.finished_at ? Date.parse(l.finished_at) - Date.parse(l.started_at) : 0), 0),
      costMicros: mine.reduce((t, l) => t + Number(l.cost_micros ?? 0), 0),
      // IA usada sem custo registrado: custo desconhecido, nunca zero.
      costUnknown: !mine.length || mine.some((l) => Number(l.tokens ?? 0) > 0 && l.cost_micros === null),
      interventions: r.steps.filter((s) => s.status === "done" && !s.output?.skipped && (s.kind === "process.approval" || s.kind === "process.human")).length,
      // Etapa de condição, aprovação ou pessoa roda duas vezes por desenho: não é retrabalho.
      reworked: r.steps.some((s) => s.attempts > 1 && s.kind !== "process.approval" && s.kind !== "process.human"),
    };
  });
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const real = facts.filter((x) => !x.dryRun);
  return {
    ...metrics(facts, {
      manualMinutes: num(process.manual_minutes), interventionMinutes: num(process.intervention_minutes),
      hourlyCostCents: num(process.hourly_cost_cents),
    }),
    runsWithIntervention: real.filter((x) => x.interventions > 0).length,
    /** Execuções que usaram IA sem custo registrado: o custo total está incompleto nelas. */
    unpricedRuns: runs.filter((r) => !r.dry_run && logs.some((l) => r.steps.some((s) => s.id === l.task_id) && Number(l.tokens ?? 0) > 0 && l.cost_micros === null)).length,
  };
}
