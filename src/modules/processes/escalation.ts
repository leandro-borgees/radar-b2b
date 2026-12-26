/**
 * Prazo de etapa vencido: vira uma tarefa comercial (uma por etapa, pela chave). Vencida, ela entra no alerta
 * "Prazo vencido" já existente. Quando a etapa termina, a tarefa é concluída junto.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ProcessSpec } from "./contract";
import { readySince } from "./runs";

const PREFIX = "process-overdue:";
const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

export async function escalateOverdue(db: SupabaseClient, now = new Date()) {
  // Só etapa acionável: a que está na fila esperando outra não está atrasada por culpa própria.
  const waiting = must(await db.from("agent_tasks").select("id,workspace_id,parent_task_id,title,input,created_at,depends_on")
    .in("status", ["waiting_human", "waiting_approval"]).like("kind", "process%").order("created_at").limit(500)) as
    { id: string; workspace_id: string; parent_task_id: string | null; title: string; input: { step?: string; dryRun?: boolean }; created_at: string; depends_on: string[] | null }[];
  let created = 0;
  for (const step of waiting) {
    if (!step.parent_task_id || step.input?.dryRun) continue;
    const ws = step.workspace_id;
    try {
      const run = must(await db.from("process_runs").select("process_id,version_id").eq("workspace_id", ws)
        .eq("task_id", step.parent_task_id).maybeSingle()) as { process_id: string; version_id: string } | null;
      if (!run) continue;
      const version = must(await db.from("process_versions").select("content").eq("workspace_id", ws).eq("id", run.version_id).single()) as
        { content: ProcessSpec };
      const hours = version.content.steps.find((s) => s.key === step.input.step)?.deadlineHours;
      if (!hours) continue;
      const deps = step.depends_on?.length ? must(await db.from("agent_tasks").select("id,status,finished_at").eq("workspace_id", ws)
        .in("id", step.depends_on)) as { id: string; status: string; finished_at: string | null }[] : [];
      const since = readySince(step, new Map(deps.map((d) => [d.id, d])));
      if (since === null) continue;
      const due = since + hours * 3600_000;
      if (due >= now.getTime()) continue;
      const process = must(await db.from("processes").select("state").eq("workspace_id", ws).eq("id", run.process_id).single()) as { state: string };
      if (process.state !== "active") continue;
      const key = `${PREFIX}${step.id}`;
      const found = must(await db.from("tasks").select("id").eq("workspace_id", ws).eq("dedupe_key", key).limit(1)) as unknown[];
      if (found.length) continue;
      const r = await db.from("tasks").insert({
        workspace_id: ws, dedupe_key: key, due_at: new Date(due).toISOString(), title: `Prazo vencido no processo: ${step.title}`.slice(0, 300),
      });
      // 23505: outro ciclo escalou ao mesmo tempo.
      if (r.error && r.error.code !== "23505") throw new Error(r.error.message);
      if (!r.error) created++;
    } catch (e) {
      console.error(JSON.stringify({ level: "warn", escalation: step.id, message: e instanceof Error ? e.message : String(e) }));
    }
  }
  await closeFinished(db, now);
  return created;
}

async function closeFinished(db: SupabaseClient, now: Date) {
  const open = must(await db.from("tasks").select("id,workspace_id,dedupe_key").like("dedupe_key", `${PREFIX}%`).is("done_at", null).limit(500)) as
    { id: string; workspace_id: string; dedupe_key: string }[];
  if (!open.length) return;
  const steps = must(await db.from("agent_tasks").select("id,status").in("id", open.map((t) => t.dedupe_key.slice(PREFIX.length)))) as
    { id: string; status: string }[];
  const finished = new Set(steps.filter((s) => ["done", "failed", "cancelled", "rejected"].includes(s.status)).map((s) => s.id));
  for (const t of open.filter((x) => finished.has(x.dedupe_key.slice(PREFIX.length))))
    must(await db.from("tasks").update({ done_at: now.toISOString() }).eq("workspace_id", t.workspace_id).eq("id", t.id));
}
