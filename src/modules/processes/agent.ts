/**
 * Executores dos processos, no runtime que já existe. Uma execução é uma tarefa raiz (process.start) com
 * filhas em agent_tasks, ligadas por depends_on: o mesmo desenho do ciclo comercial do diretor.
 *
 * Atenção: tarefa com created_by é "manual" (dispensa agente ligado e autonomia de escrita). Só as etapas de
 * controle (início, condição, aprovação, pessoa) e os testes levam o nome de quem publicou; etapa real de
 * agente só leva quando uma pessoa pediu a execução.
 */
import { requestApproval, consumeApproval } from "@/modules/agents/approvals";
import { AGENTS, agentDef, denial } from "@/modules/agents/registry";
import { createTask } from "@/modules/agents/runtime";
import type { AgentContext, AgentHandler, AgentResult } from "@/modules/agents/types";
import { agents as skillHandlers } from "@/modules/skills/agent";
import { ancestors, topological, type ProcessSpec, type Step } from "./contract";
import { resolveInputs } from "./inputs";

export const APPROVAL_KIND = "process.step";
/** Executores que dependem do ciclo do diretor ou criam outros ciclos não entram em processos. */
const FORBIDDEN = new Set(["director.cycle", "director.dispatch", "director.close", "research.accept", "skill.run"]);
export const allowedActions = (handlers: AgentHandler[]) =>
  handlers.filter((h) => h.standalone && !FORBIDDEN.has(h.kind) && !h.kind.startsWith("process"));
export const wrapped = (kind: string) => `process:${kind}`;

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

type Input = {
  cycle: string; runId: string; step: string; dryRun?: boolean; restricted?: boolean;
  approvals?: string[]; confirmedBy?: string; optional?: boolean;
};

async function load(ctx: AgentContext, runId: string) {
  const run = must(await ctx.db.from("process_runs").select("id,process_id,version_id,dry_run,trigger,slot,created_by")
    .eq("workspace_id", ctx.workspaceId).eq("id", runId).single()) as
    { id: string; process_id: string; version_id: string; dry_run: boolean; trigger: string; slot: string; created_by: string | null };
  const process = must(await ctx.db.from("processes").select("id,state").eq("workspace_id", ctx.workspaceId).eq("id", run.process_id).single()) as
    { id: string; state: "off" | "active" | "paused" };
  const version = must(await ctx.db.from("process_versions").select("id,content,content_hash,published_by")
    .eq("workspace_id", ctx.workspaceId).eq("id", run.version_id).single()) as
    { id: string; content: ProcessSpec; content_hash: string; published_by: string | null };
  return { run, process, version };
}

/** Relido no instante de executar: desligar e pausar valem para o que já estava na fila. Teste não depende disso. */
async function held(ctx: AgentContext, input: Input): Promise<AgentResult | null> {
  if (input.dryRun) return null;
  const { process } = await load(ctx, input.runId);
  if (process.state === "off") throw new Error("Processo desligado: etapa não executada.");
  if (process.state === "paused") return { summary: "Processo pausado.", needsHuman: "retomar o processo.", blocking: true, output: { paused: true } };
  return null;
}

/** As aprovações anteriores precisam ter sido realmente usadas: marcar a tarefa como feita não basta. */
async function assertApproved(ctx: AgentContext, input: Input) {
  if (input.dryRun || !input.approvals?.length) return;
  const rows = must(await ctx.db.from("approvals").select("subject").eq("workspace_id", ctx.workspaceId)
    .eq("action_kind", APPROVAL_KIND).eq("status", "used").in("subject", input.approvals)) as { subject: string }[];
  if (new Set(rows.map((r) => r.subject)).size < input.approvals.length) throw new Error("Etapa sem a aprovação exigida: nada foi feito.");
}

/** Processo em sugestão (ou aprovação ainda não dada) não altera registros nem age fora do Radar. */
function restrict(ctx: AgentContext, agent: string): AgentContext {
  const effect = (name: string) => agentDef(agent)?.tools.find((t) => t.name === name)?.effect;
  return {
    ...ctx, manual: false, autonomy: "suggest",
    tool: async (name, fn) => {
      if (denial(agent, name, { autonomy: "suggest", disabled_tools: [], manual: false }) || effect(name) === "external") {
        throw new Error(`O processo não autoriza alterar registros nesta etapa: ${name}`);
      }
      return ctx.tool(name, fn);
    },
  };
}

type SkillRef = { id: string; skill_id: string; content: { agent: string } };

async function startRun(ctx: AgentContext, input: { runId: string }, handlers: AgentHandler[]): Promise<AgentResult> {
  const { run, process, version } = await load(ctx, input.runId);
  const spec = version.content;
  // Pausado ainda monta as etapas: cada uma se segura sozinha até a retomada.
  if (!run.dry_run && process.state === "off") throw new Error("Processo desligado.");
  const skills = new Map<string, SkillRef>();
  for (const step of spec.steps.filter((s) => s.type === "skill")) {
    const skill = must(await ctx.db.from("skills").select("id,suspended_at").eq("workspace_id", ctx.workspaceId).eq("slug", step.action).maybeSingle()) as
      { id: string; suspended_at: string | null } | null;
    const live = skill && !skill.suspended_at ? must(await ctx.db.from("skill_versions").select("id,skill_id,content").eq("workspace_id", ctx.workspaceId)
      .eq("skill_id", skill.id).eq("status", "published").maybeSingle()) as SkillRef | null : null;
    if (!live) throw new Error(`Skill "${step.action}" não está publicada.`);
    skills.set(step.key, live);
  }
  const ids = new Map<string, string>();
  for (const step of topological(spec.steps)) {
    const before = ancestors(spec.steps, step);
    const approvals = before.filter((s) => s.type === "approval").map((s) => ids.get(s.key)!);
    const base: Input = {
      cycle: ctx.taskId, runId: run.id, step: step.key, dryRun: run.dry_run, optional: step.optional,
      approvals: approvals.length ? approvals : undefined,
      restricted: spec.autonomy !== "auto_limited" && !(spec.autonomy === "approval" && approvals.length),
    };
    const task = taskFor(step, base, handlers, skills.get(step.key));
    const real = !run.dry_run && (step.type === "agent" || step.type === "skill");
    const made = await ctx.tool("tasks.create", () => createTask(ctx.db, ctx.workspaceId, {
      agent: task.agent, kind: task.kind, title: `${spec.name}: ${step.title}`, input: task.input,
      dependsOn: step.dependsOn.map((d) => ids.get(d)!), parentTaskId: ctx.taskId, dedupeKey: `proc:${run.id}:${step.key}`,
      createdBy: real ? run.created_by : run.created_by ?? version.published_by,
    }));
    ids.set(step.key, made.id);
  }
  return { summary: `${run.dry_run ? "Teste sem efeito: " : ""}${ids.size} etapa(s) na fila.`, output: { steps: ids.size } };
}

function taskFor(step: Step, base: Input, handlers: AgentHandler[], skill?: SkillRef) {
  if (step.type === "agent") {
    const [agent, kind] = step.action.split(":");
    if (!allowedActions(handlers).some((h) => h.agent === agent && h.kind === kind)) throw new Error(`Ação não disponível: ${step.action}`);
    return { agent, kind: base.dryRun ? "process.simulate" : wrapped(kind), input: { ...base, ...step.input, action: step.action } };
  }
  if (step.type === "skill") {
    return { agent: skill!.content.agent, kind: "process.skill", input: { ...base, skillId: skill!.skill_id, versionId: skill!.id, input: step.input } };
  }
  return { agent: "director", kind: `process.${step.type}`, input: { ...base, when: step.when } };
}

/** Teste: confere elegibilidade sem chamar o executor real (que grava sinais, rascunhos etc.). */
async function simulate(ctx: AgentContext, input: Record<string, unknown>): Promise<AgentResult> {
  const action = String(input.action ?? "");
  const [agent] = action.split(":");
  const cfg = must(await ctx.db.from("agent_configs").select("enabled,autonomy").eq("workspace_id", ctx.workspaceId)
    .eq("agent", agent).maybeSingle()) as { enabled: boolean; autonomy: string } | null;
  const warning = cfg?.enabled ? "" : " Atenção: o agente está desligado; na agenda real esta etapa pararia.";
  return { summary: `Teste sem efeito: ${action} disponível (autonomia ${cfg?.autonomy ?? "suggest"}).${warning}`, output: { simulated: true } };
}

/** Condição falsa: as etapas seguintes saem como "puladas", sem falhar a execução. */
async function gate(ctx: AgentContext, input: Input & { when?: Step["when"] }): Promise<AgentResult> {
  const hold = await held(ctx, input);
  if (hold) return hold;
  const when = input.when!;
  const { version } = await load(ctx, input.runId);
  const siblings = must(await ctx.db.from("agent_tasks").select("id,input,output,status").eq("workspace_id", ctx.workspaceId)
    .eq("parent_task_id", input.cycle)) as { id: string; input: Input; output: Record<string, unknown> | null; status: string }[];
  const value = siblings.find((t) => t.input.step === when.from)?.output?.[when.field];
  const found = Array.isArray(value) ? value.length > 0 : Number(value ?? 0) > 0;
  // Em teste não há resultado real: a condição é só conferida e o caminho segue.
  const pass = input.dryRun || (when.op === "gt0" ? found : !found);
  if (!pass) {
    const after = version.content.steps.filter((s) => ancestors(version.content.steps, s).some((a) => a.key === input.step));
    for (const s of after) {
      const task = siblings.find((t) => t.input.step === s.key);
      if (!task) continue;
      must(await ctx.db.from("agent_tasks").update({ status: "done", summary: "Pulada pela condição.", output: { skipped: true }, finished_at: new Date().toISOString() })
        .eq("workspace_id", ctx.workspaceId).eq("id", task.id).eq("status", "queued"));
    }
  }
  return { summary: pass ? "Condição atendida." : "Condição não atendida: etapas seguintes puladas.", output: { pass } };
}

/**
 * Aprovação ligada a esta tarefa, versão, conteúdo e resultados anteriores. Conferida no instante de
 * executar: mudou a versão publicada ou o que veio antes, pede de novo.
 */
async function approval(ctx: AgentContext, input: Input): Promise<AgentResult> {
  const hold = await held(ctx, input);
  if (hold) return hold;
  const { run, version } = await load(ctx, input.runId);
  const me = must(await ctx.db.from("agent_tasks").select("depends_on,title").eq("workspace_id", ctx.workspaceId).eq("id", ctx.taskId).single()) as
    { depends_on: string[]; title: string };
  const before = me.depends_on.length ? must(await ctx.db.from("agent_tasks").select("id,output,summary").eq("workspace_id", ctx.workspaceId)
    .in("id", me.depends_on).order("id")) as { id: string; output: unknown; summary: string | null }[] : [];
  const live = must(await ctx.db.from("process_versions").select("id").eq("workspace_id", ctx.workspaceId)
    .eq("process_id", run.process_id).eq("status", "published").maybeSingle()) as { id: string } | null;
  const content = {
    processId: run.process_id, versionId: version.id, contentHash: version.content_hash, publishedVersionId: live?.id ?? null,
    run: run.id, step: input.step, dryRun: run.dry_run, before,
  };
  const ask = { actionKind: APPROVAL_KIND, subject: ctx.taskId, content };
  const found = must(await ctx.db.from("approvals").select("id,status").eq("workspace_id", ctx.workspaceId)
    .eq("action_kind", APPROVAL_KIND).eq("subject", ctx.taskId).order("created_at", { ascending: false }).limit(1)) as { id: string; status: string }[];
  const last = found[0];
  if (last?.status === "used") return { summary: "Aprovada pelo proprietário.", output: { approved: true } };
  if (last?.status === "approved" && await consumeApproval(ctx.db, ctx.workspaceId, last.id, ask)) {
    return { summary: "Aprovada pelo proprietário.", output: { approved: true } };
  }
  await requestApproval(ctx.db, ctx.workspaceId, { ...ask, title: me.title, taskId: ctx.taskId, ttlHours: 72 });
  return { summary: last?.status === "approved" ? "O conteúdo mudou desde a aprovação: aprove de novo." : "Aguardando aprovação do proprietário.", needsApproval: true };
}

async function human(ctx: AgentContext, input: Input): Promise<AgentResult> {
  const hold = await held(ctx, input);
  if (hold) return hold;
  await assertApproved(ctx, input);
  if (input.dryRun) return { summary: "Teste sem efeito: aqui uma pessoa faria a tarefa.", output: { simulated: true } };
  if (input.confirmedBy) return { summary: "Concluída por uma pessoa.", output: { confirmed: true } };
  return { summary: "Tarefa de pessoa.", needsHuman: "fazer a tarefa e marcar como concluída.", blocking: true };
}

export function processHandlers(base: AgentHandler[]): AgentHandler[] {
  const control = (kind: string, title: string, run: AgentHandler["run"]): AgentHandler => ({ agent: "director", kind, title, run });
  return [
    control("process.start", "Iniciar processo", (ctx, input) => startRun(ctx, input as { runId: string }, base)),
    control("process.gate", "Conferir condição", (ctx, input) => gate(ctx, input as Input & { when?: Step["when"] })),
    control("process.approval", "Aprovar etapa", (ctx, input) => approval(ctx, input as Input)),
    control("process.human", "Tarefa de pessoa", (ctx, input) => human(ctx, input as Input)),
    ...AGENTS.map((a): AgentHandler => ({
      agent: a.key, kind: "process.simulate", title: "Testar etapa",
      run: async (ctx, input) => simulate(ctx, input),
    })),
    // A Skill roda na fila do próprio agente dela: ferramentas, registro e cancelamento são os de sempre.
    ...AGENTS.map((a): AgentHandler => ({
      agent: a.key, kind: "process.skill", title: "Executar Skill",
      run: async (ctx, raw) => {
        const input = raw as Input & Record<string, unknown>;
        const hold = await held(ctx, input);
        if (hold) return hold;
        await assertApproved(ctx, input);
        const values = await resolveInputs(ctx.db, ctx.workspaceId, (input.input ?? {}) as Record<string, string>);
        return skillHandlers.find((h) => h.agent === a.key)!.run(ctx, { ...input, input: values });
      },
    })),
    ...allowedActions(base).map((h): AgentHandler => ({
      agent: h.agent, kind: wrapped(h.kind), title: h.title, minSeconds: h.minSeconds,
      run: async (ctx, raw) => {
        const input = raw as unknown as Input;
        const hold = await held(ctx, input);
        if (hold) return hold;
        await assertApproved(ctx, input);
        return h.run(input.restricted ? restrict(ctx, h.agent) : ctx, raw);
      },
    })),
  ];
}
