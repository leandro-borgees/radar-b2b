/** Catálogo, versões, gatilhos e acompanhamento dos processos. Gravação sempre com o cliente do servidor. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { enqueue } from "@/lib/jobs";
import { stable } from "@/modules/agents/approvals";
import { HANDLERS } from "@/modules/agents/handlers";
import { cancelTask, createTask, rejectTask } from "@/modules/agents/runtime";
import { inputSchema } from "@/modules/skills/contract";
import { listSkills } from "@/modules/skills/service";
import { allowedActions, APPROVAL_KIND } from "./agent";
import { PROCESS_CATALOG } from "./catalog";
import { metrics, occurrence, runStatus, specSchema, validateSpec, type Known, type ProcessEvent, type ProcessSpec, type RunFacts } from "./contract";
import { sampleInputs } from "./inputs";

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
export const missingTable = (code?: string) => code === "42P01" || code === "PGRST205";

export type ProcessRow = {
  id: string; slug: string; state: "off" | "active" | "paused"; next_run_at: string | null; activated_at: string | null;
  manual_minutes: number | null; intervention_minutes: number | null; hourly_cost_cents: number | null;
  baseline_source: string | null; baseline_at: string | null;
};
export type VersionRow = {
  id: string; process_id: string; number: number; status: "draft" | "published" | "superseded";
  content: ProcessSpec; content_hash: string; published_at: string | null;
};
const COLS = "id,slug,state,next_run_at,activated_at,manual_minutes,intervention_minutes,hourly_cost_cents,baseline_source,baseline_at";
const VCOLS = "id,process_id,number,status,content,content_hash,published_at";

export const actionOptions = () => allowedActions(HANDLERS).map((h) => ({ value: `${h.agent}:${h.kind}`, label: h.title }));

export async function known(db: SupabaseClient, ws: string): Promise<Known> {
  const skills = new Map<string, { autonomy: string; check(input: unknown): string | null }>();
  for (const s of await listSkills(db, ws)) {
    if (s.suspended_at || s.live?.status !== "published") continue;
    const content = s.live.content;
    skills.set(s.slug, {
      autonomy: content.autonomy,
      check: (input) => {
        const r = inputSchema(content).safeParse(sampleInputs(input as Record<string, string>));
        return r.success ? null : `entrada da Skill incompleta (${r.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "entrada"}: ${i.message}`).join("; ")}).`;
      },
    });
  }
  return { actions: new Set(actionOptions().map((a) => a.value)), skills };
}

export async function getProcess(db: SupabaseClient, ws: string, id: string) {
  const process = must(await db.from("processes").select(COLS).eq("workspace_id", ws).eq("id", id).maybeSingle()) as ProcessRow | null;
  if (!process) throw new Error("Processo não encontrado.");
  const versions = must(await db.from("process_versions").select(VCOLS).eq("workspace_id", ws).eq("process_id", id)
    .order("number", { ascending: false })) as VersionRow[];
  return { process, versions, live: versions.find((v) => v.status === "published") ?? null, latest: versions[0] };
}

export async function listProcesses(db: SupabaseClient, ws: string) {
  const rows = must(await db.from("processes").select(COLS).eq("workspace_id", ws).order("slug")) as ProcessRow[];
  const versions = must(await db.from("process_versions").select(VCOLS).eq("workspace_id", ws)
    .order("number", { ascending: false }).limit(1000)) as VersionRow[];
  return rows.map((p) => {
    const mine = versions.filter((v) => v.process_id === p.id);
    return { ...p, live: mine.find((v) => v.status === "published") ?? null, latest: mine[0] };
  }).filter((p) => p.latest);
}

/** Instala o inventário inicial como rascunho, desligado. Repetir não duplica. */
export async function installProcesses(db: SupabaseClient, ws: string, userId: string) {
  const have = new Set((must(await db.from("processes").select("slug").eq("workspace_id", ws)) as { slug: string }[]).map((r) => r.slug));
  let added = 0;
  for (const item of PROCESS_CATALOG) {
    if (have.has(item.slug)) continue;
    const row = must(await db.from("processes").insert({ workspace_id: ws, slug: item.slug }).select("id").single()) as { id: string };
    await insertVersion(db, ws, row.id, 1, specSchema.parse(item.spec), userId);
    added++;
  }
  return added;
}

const insertVersion = async (db: SupabaseClient, ws: string, processId: string, number: number, content: ProcessSpec, userId: string) =>
  (must(await db.from("process_versions").insert({
    workspace_id: ws, process_id: processId, number, content, content_hash: sha256(stable(content)), author_id: userId,
  }).select("id").single()) as { id: string }).id;

export async function createProcess(db: SupabaseClient, ws: string, slug: string, value: unknown, userId: string) {
  const content = specSchema.parse(value);
  const row = must(await db.from("processes").insert({ workspace_id: ws, slug }).select("id").single()) as { id: string };
  return { processId: row.id, versionId: await insertVersion(db, ws, row.id, 1, content, userId) };
}

/** Rascunho é editado no lugar; depois de publicada, a mudança vira versão nova. */
export async function saveDraft(db: SupabaseClient, ws: string, processId: string, value: unknown, userId: string) {
  const content = validateSpec(value, await known(db, ws));
  const { latest } = await getProcess(db, ws, processId);
  if (latest.status !== "draft") return insertVersion(db, ws, processId, latest.number + 1, content, userId);
  must(await db.from("process_versions").update({ content, content_hash: sha256(stable(content)), author_id: userId })
    .eq("workspace_id", ws).eq("id", latest.id).eq("status", "draft"));
  return latest.id;
}

export async function publishVersion(db: SupabaseClient, ws: string, versionId: string, userId: string) {
  const v = must(await db.from("process_versions").select(VCOLS).eq("workspace_id", ws).eq("id", versionId).maybeSingle()) as VersionRow | null;
  if (!v || v.status !== "draft") throw new Error("Versão não encontrada ou já publicada.");
  validateSpec(v.content, await known(db, ws));
  const { process, live } = await getProcess(db, ws, v.process_id);
  // Com o processo ligado ou pausado, a versão nova precisa poder rodar.
  const problem = process.state === "off" ? null : await activationProblem(db, ws, v.content);
  if (problem) throw new Error(`Desligue o processo antes de publicar: ${problem}`);
  const mark = (id: string, patch: Record<string, unknown>) => db.from("process_versions").update(patch).eq("workspace_id", ws).eq("id", id);
  if (live) must(await mark(live.id, { status: "superseded" }));
  const published = await mark(v.id, { status: "published", published_by: userId, published_at: new Date().toISOString() });
  if (published.error) {
    // Sem a nova, a anterior continua valendo.
    if (live) await mark(live.id, { status: "published" });
    throw new Error(published.error.message);
  }
  // Gatilho novo num processo ligado vale daqui em diante: não dispara sobre o que já tinha acontecido.
  if (process.state !== "off" && live && stable(live.content.trigger) !== stable(v.content.trigger)) {
    must(await db.from("processes").update({ activated_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", v.process_id));
  }
  // Mudança material: o que foi aprovado para a versão anterior deixa de valer.
  await revokeApprovals(db, ws, v.process_id);
  must(await db.from("processes").update({ next_run_at: null }).eq("workspace_id", ws).eq("id", v.process_id));
}

async function openRuns(db: SupabaseClient, ws: string, processId: string) {
  return (await listRuns(db, ws, processId, 100)).filter((r) => r.open);
}

async function revokeApprovals(db: SupabaseClient, ws: string, processId: string) {
  const tasks = (await openRuns(db, ws, processId)).flatMap((r) => r.steps.map((s) => s.id));
  if (!tasks.length) return;
  must(await db.from("approvals").update({ status: "revoked" }).eq("workspace_id", ws).eq("action_kind", APPROVAL_KIND)
    .in("subject", tasks).in("status", ["pending", "approved"]));
  // Quem esperava decisão volta à fila e pede de novo sobre a versão atual.
  must(await db.from("agent_tasks").update({ status: "queued", finished_at: null }).eq("workspace_id", ws).in("id", tasks).eq("status", "waiting_approval"));
}

/** O que impede ligar. Agenda própria do agente rodando a mesma ação duplicaria o trabalho. */
export async function activationProblem(db: SupabaseClient, ws: string, spec: ProcessSpec) {
  if (spec.autonomy === "off") return "A versão publicada está com autonomia desligada.";
  if (spec.trigger.type === "manual") return null;
  const configs = must(await db.from("agent_configs").select("agent,enabled,autonomy,schedule_hours").eq("workspace_id", ws)) as
    { agent: string; enabled: boolean; autonomy: string; schedule_hours: number | null }[];
  const skills = spec.steps.some((s) => s.type === "skill") ? await listSkills(db, ws) : [];
  for (const step of spec.steps.filter((s) => s.type === "agent" || s.type === "skill")) {
    const [name, kind] = step.action.split(":");
    const agent = step.type === "skill" ? skills.find((s) => s.slug === step.action)?.live?.content.agent : name;
    const first = HANDLERS.find((h) => h.agent === agent && h.standalone && h.kind !== "director.cycle");
    const cfg = configs.find((c) => c.agent === agent);
    if (spec.trigger.type === "schedule" && step.type === "agent" && cfg?.enabled && cfg.schedule_hours && first?.kind === kind) {
      return `O agente desta etapa ("${step.title}") já a executa pela própria agenda. Desligue a agenda do agente ou deixe o processo manual.`;
    }
    if (!cfg?.enabled) return `Ligue o agente da etapa "${step.title}": na agenda ou por evento, agente desligado não executa.`;
  }
  return null;
}

/** active: liga. paused: segura gatilhos e etapas pendentes. off: desliga e cancela o que está aberto. */
export async function setState(db: SupabaseClient, ws: string, processId: string, state: ProcessRow["state"]) {
  const { process, live } = await getProcess(db, ws, processId);
  if (state === "active") {
    if (!live) throw new Error("Publique uma versão antes de ligar.");
    const problem = await activationProblem(db, ws, live.content);
    if (problem) throw new Error(problem);
  }
  if (state === "paused" && process.state !== "active") throw new Error("Só um processo ativo pode ser pausado.");
  must(await db.from("processes").update({
    state, ...(state === "active" && process.state === "off" ? { activated_at: new Date().toISOString(), next_run_at: null } : {}),
  }).eq("workspace_id", ws).eq("id", processId));
  if (state === "off") {
    for (const run of await openRuns(db, ws, processId)) if (!run.dry_run) await cancelRun(db, ws, run.id);
  }
  if (state === "active" && process.state === "paused") {
    for (const run of await openRuns(db, ws, processId)) {
      for (const s of run.steps.filter((t) => t.status === "waiting_human" && t.output?.paused)) await requeue(db, ws, s.id);
    }
  }
}

/** Volta à fila sem mudar quem pediu (retryTask tornaria a etapa manual, com mais poder). */
async function requeue(db: SupabaseClient, ws: string, taskId: string, patch: Record<string, unknown> = {}) {
  const rows = must(await db.from("agent_tasks").update({ status: "queued", error: null, finished_at: null, ...patch })
    .eq("workspace_id", ws).eq("id", taskId).in("status", ["waiting_human", "waiting_approval"]).select("id")) as { id: string }[];
  if (rows.length) await enqueue(db, { workspaceId: ws, kind: "agent.run", payload: { taskId }, dedupeKey: `agent:${taskId}:resume:${Date.now()}` });
  return rows.length > 0;
}

/** Marca uma tarefa de pessoa como feita; o runtime conclui e libera as seguintes. */
export async function confirmStep(db: SupabaseClient, ws: string, taskId: string, userId: string) {
  const task = must(await db.from("agent_tasks").select("kind,input").eq("workspace_id", ws).eq("id", taskId).maybeSingle()) as
    { kind: string; input: Record<string, unknown> } | null;
  if (task?.kind !== "process.human") throw new Error("Essa etapa não é uma tarefa de pessoa.");
  if (!await requeue(db, ws, taskId, { input: { ...task.input, confirmedBy: userId } })) throw new Error("A etapa não está aguardando.");
}

export async function cancelRun(db: SupabaseClient, ws: string, runId: string) {
  const run = must(await db.from("process_runs").select("task_id").eq("workspace_id", ws).eq("id", runId).maybeSingle()) as { task_id: string | null } | null;
  if (!run?.task_id) throw new Error("Execução não encontrada.");
  await cancelTask(db, ws, run.task_id);
  // A raiz já concluída também fica cancelada: é o que interrompe as etapas em andamento.
  must(await db.from("agent_tasks").update({ status: "cancelled" }).eq("workspace_id", ws).eq("id", run.task_id));
  const children = must(await db.from("agent_tasks").select("id").eq("workspace_id", ws).eq("parent_task_id", run.task_id)) as { id: string }[];
  if (children.length) {
    must(await db.from("approvals").update({ status: "revoked" }).eq("workspace_id", ws).eq("action_kind", APPROVAL_KIND)
      .in("subject", children.map((c) => c.id)).in("status", ["pending", "approved"]));
  }
}

/** Cria (uma única vez por `slot`) a execução e a tarefa raiz. O resto é o runtime. */
export async function startProcess(db: SupabaseClient, ws: string, processId: string,
  o: { trigger: "manual" | "schedule" | "event"; slot: string; userId?: string | null; dryRun?: boolean; versionId?: string }) {
  const { process, live, latest } = await getProcess(db, ws, processId);
  const dryRun = o.dryRun === true;
  // Teste pode rodar o rascunho; execução real, só a versão publicada com o processo ativo.
  const version = dryRun ? latest : live;
  if (!dryRun && (process.state !== "active" || !version)) throw new Error("Ligue o processo (com versão publicada) antes de executar.");
  if (!dryRun && version!.content.autonomy === "off") throw new Error("A versão publicada está com autonomia desligada.");
  const found = async () => must(await db.from("process_runs").select("id,task_id,version_id").eq("workspace_id", ws)
    .eq("process_id", processId).eq("slot", o.slot).maybeSingle()) as { id: string; task_id: string | null; version_id: string } | null;
  let run = await found();
  const created = !run;
  if (!run) {
    // Skill suspensa, desligada ou com outra entrada desde a publicação é pega aqui.
    validateSpec(version!.content, await known(db, ws));
    if (!dryRun) {
      const open = (await openRuns(db, ws, processId)).filter((r) => !r.dry_run);
      if (open.length >= version!.content.maxOpenRuns) throw new Error("Já há uma execução em andamento deste processo.");
    }
    const inserted = await db.from("process_runs").insert({
      workspace_id: ws, process_id: processId, version_id: version!.id, trigger: o.trigger, slot: o.slot,
      dry_run: dryRun, created_by: o.userId ?? null,
    }).select("id,task_id,version_id").single();
    if (inserted.error && inserted.error.code !== "23505") throw new Error(inserted.error.message);
    run = inserted.data ?? (await found())!;
  }
  if (!run.task_id) {
    const publisher = must(await db.from("process_versions").select("published_by,author_id").eq("workspace_id", ws).eq("id", run.version_id).single()) as
      { published_by: string | null; author_id: string | null };
    const root = await createTask(db, ws, {
      agent: "director", kind: "process.start", title: `${dryRun ? "Teste" : "Processo"}: ${version!.content.name}`,
      input: { runId: run.id }, dedupeKey: `proc:${run.id}`, createdBy: o.userId ?? publisher.published_by ?? publisher.author_id,
    });
    must(await db.from("process_runs").update({ task_id: root.id }).eq("workspace_id", ws).eq("id", run.id));
    run.task_id = root.id;
  }
  return { runId: run.id, taskId: run.task_id, created };
}

export type StepRow = {
  id: string; status: string; title: string; kind: string; agent: string; summary: string | null; error: string | null; attempts: number;
  depends_on: string[]; input: { step?: string; optional?: boolean }; output: Record<string, unknown> | null; created_at: string; finished_at: string | null;
  overdue: boolean;
};

export async function listRuns(db: SupabaseClient, ws: string, processId: string, limit = 20) {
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
  return runs.map((r) => {
    const root = rootRows.find((t) => t.id === r.task_id);
    const steps: StepRow[] = tasks.filter((t) => t.parent_task_id === r.task_id).map((t) => {
      const hours = specs.get(r.version_id)?.steps.find((s) => s.key === t.input.step)?.deadlineHours;
      return { ...t, overdue: Boolean(hours) && !["done", "cancelled", "rejected"].includes(t.status)
        && Date.parse(t.created_at) + hours! * 3600_000 < Date.now() };
    });
    // "Aberta" é o que ainda pode produzir efeito, mesmo que outra etapa já tenha falhado.
    const open = root?.status !== "cancelled" && (!root || ["queued", "running"].includes(root.status)
      || steps.some((s) => ["queued", "running", "waiting_approval", "waiting_human"].includes(s.status)));
    return { ...r, steps, status: runStatus(root?.status ?? null, steps), open, error: root?.error ?? null };
  });
}

/** Indicadores das últimas 100 execuções. Duração e custo vêm do registro do runtime. */
export async function processMetrics(db: SupabaseClient, ws: string, process: ProcessRow) {
  const runs = await listRuns(db, ws, process.id, 100);
  const ids = runs.flatMap((r) => r.steps.map((s) => s.id));
  const logs = ids.length ? must(await db.from("agent_runs").select("task_id,started_at,finished_at,cost_micros")
    .eq("workspace_id", ws).in("task_id", ids).limit(2000)) as { task_id: string; started_at: string; finished_at: string | null; cost_micros: number | null }[] : [];
  const facts: RunFacts[] = runs.map((r) => {
    const mine = logs.filter((l) => r.steps.some((s) => s.id === l.task_id));
    return {
      status: r.status, dryRun: r.dry_run,
      ms: mine.reduce((t, l) => t + (l.finished_at ? Date.parse(l.finished_at) - Date.parse(l.started_at) : 0), 0),
      costMicros: mine.reduce((t, l) => t + Number(l.cost_micros ?? 0), 0),
      interventions: r.steps.filter((s) => s.status === "done" && !s.output?.skipped && (s.kind === "process.approval" || s.kind === "process.human")).length,
      // Etapa de condição, aprovação ou pessoa roda duas vezes por desenho: não é retrabalho.
      reworked: r.steps.some((s) => s.attempts > 1 && s.kind !== "process.approval" && s.kind !== "process.human"),
    };
  });
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return metrics(facts, {
    manualMinutes: num(process.manual_minutes), interventionMinutes: num(process.intervention_minutes),
    hourlyCostCents: num(process.hourly_cost_cents),
  });
}

export async function saveBaseline(db: SupabaseClient, ws: string, processId: string, o: {
  manualMinutes: number; interventionMinutes: number; hourlyCostCents: number | null; source: string; userId: string;
}) {
  if (!(o.manualMinutes > 0) || !(o.interventionMinutes >= 0) || o.source.trim().length < 3) {
    throw new Error("Informe o tempo manual (maior que zero), o tempo de cada intervenção e de onde veio a medida.");
  }
  must(await db.from("processes").update({
    manual_minutes: o.manualMinutes, intervention_minutes: o.interventionMinutes, hourly_cost_cents: o.hourlyCostCents,
    baseline_source: o.source.trim().slice(0, 300), baseline_by: o.userId, baseline_at: new Date().toISOString(),
  }).eq("workspace_id", ws).eq("id", processId));
}

/** De onde sai cada evento. A coluna é a data em que ele aconteceu; vazia = não aconteceu. */
const EVENT_SOURCE: Record<ProcessEvent, { table: string; column: string }> = {
  "lead.novo": { table: "opportunities", column: "created_at" },
  "sinal.novo": { table: "signals", column: "created_at" },
  "lead.qualificado": { table: "opportunities", column: "qualified_at" },
  "proposta.publicada": { table: "quote_versions", column: "published_at" },
  "pedido.ganho": { table: "opportunities", column: "won_at" },
  "reuniao.nova": { table: "meetings", column: "created_at" },
};
/** Os dois primeiros eventos guardam a chave antiga; os demais levam o nome (lead e pedido têm o mesmo id). */
const eventSlot = (event: ProcessEvent, id: string) => (event === "lead.novo" || event === "sinal.novo" ? `evento:${id}` : `evento:${event}:${id}`);

/** Gatilhos de agenda e de evento e retomada das aprovações decididas. Sem a migração 0034, não faz nada. */
export async function scheduleProcesses(db: SupabaseClient, now = new Date()) {
  const active = await db.from("processes").select(`workspace_id,${COLS}`).eq("state", "active").limit(200);
  if (active.error) {
    if (missingTable(active.error.code)) return;
    throw new Error(active.error.message);
  }
  await resumeDecided(db);
  const rows = active.data as unknown as (ProcessRow & { workspace_id: string })[];
  if (!rows.length) return;
  const paused = new Set((must(await db.from("radar_settings").select("workspace_id").eq("automations_paused", true)) as { workspace_id: string }[])
    .map((r) => r.workspace_id));
  for (const p of rows) {
    if (paused.has(p.workspace_id)) continue;
    // Um processo com problema não impede os outros.
    try {
      const { live } = await getProcess(db, p.workspace_id, p.id);
      const trigger = live?.content.trigger;
      if (trigger?.type === "schedule" && trigger.every) {
        if (p.next_run_at && Date.parse(p.next_run_at) > now.getTime()) continue;
        const due = occurrence({ every: trigger.every, time: trigger.time!, weekday: trigger.weekday }, now);
        // Ligado depois da hora marcada: só começa na próxima.
        if (p.activated_at && due.last.getTime() >= Date.parse(p.activated_at)) {
          await startProcess(db, p.workspace_id, p.id, { trigger: "schedule", slot: due.slot });
        }
        must(await db.from("processes").update({ next_run_at: due.next.toISOString() }).eq("id", p.id));
      } else if (trigger?.type === "schedule") {
        if (p.next_run_at && Date.parse(p.next_run_at) > now.getTime()) continue;
        const every = trigger.everyHours! * 3600_000;
        await startProcess(db, p.workspace_id, p.id, { trigger: "schedule", slot: `agenda:${Math.floor(now.getTime() / every)}` });
        must(await db.from("processes").update({ next_run_at: new Date(now.getTime() + every).toISOString() }).eq("id", p.id));
      } else if (trigger?.type === "event" && p.activated_at) {
        // Do mais antigo para o mais novo, em páginas: com o teto de execuções cheio, nada se perde.
        for (let from = 0; from < 5000; from += 100) {
          const event = trigger.event!, source = EVENT_SOURCE[event];
          const found = await db.from(source.table).select("id").eq("workspace_id", p.workspace_id)
            .gte(source.column, p.activated_at).order(source.column).order("id").range(from, from + 99);
          if (found.error && missingTable(found.error.code)) break;
          const events = must(found) as { id: string }[];
          if (!events.length) break;
          const slots = events.map((e) => eventSlot(event, e.id));
          const seen = new Set((must(await db.from("process_runs").select("slot").eq("workspace_id", p.workspace_id)
            .eq("process_id", p.id).in("slot", slots)) as { slot: string }[]).map((r) => r.slot));
          for (const slot of slots) {
            if (!seen.has(slot)) await startProcess(db, p.workspace_id, p.id, { trigger: "event", slot });
          }
        }
      }
    } catch (e) {
      console.error(JSON.stringify({ level: "warn", process: p.id, message: e instanceof Error ? e.message : String(e) }));
    }
  }
}

export async function resumeDecided(db: SupabaseClient, ws?: string) {
  let query = db.from("agent_tasks").select("id,workspace_id").eq("kind", "process.approval").eq("status", "waiting_approval");
  if (ws) query = query.eq("workspace_id", ws);
  const waiting = must(await query.limit(200)) as { id: string; workspace_id: string }[];
  if (!waiting.length) return;
  const asked = must(await db.from("approvals").select("subject,status,expires_at").eq("action_kind", APPROVAL_KIND)
    .in("subject", waiting.map((t) => t.id)).order("created_at", { ascending: false })) as { subject: string; status: string; expires_at: string }[];
  for (const t of waiting) {
    // Só o pedido mais recente vale.
    const last = asked.find((d) => d.subject === t.id);
    if (!last) continue;
    if (last.status === "rejected") await rejectTask(db, t.workspace_id, t.id, "Reprovada pelo proprietário.");
    // Aprovada segue; revogada ou vencida volta à fila para pedir de novo.
    else if (last.status === "approved" || last.status === "revoked" || Date.parse(last.expires_at) <= Date.now()) {
      await requeue(db, t.workspace_id, t.id);
    }
  }
}
