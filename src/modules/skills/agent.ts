/**
 * Executor de Skills dentro do runtime existente. A Skill só restringe o agente: apenas leituras da própria
 * lista, nenhuma escrita nem efeito externo. O resultado é sempre sugestão para uma pessoa usar.
 */
import { AGENTS } from "@/modules/agents/registry";
import { mask } from "@/modules/ai/mask";
import type { AgentContext, AgentHandler, AgentResult } from "@/modules/agents/types";
import { emergencyState } from "@/modules/maintenance/emergency";
import { stable } from "@/modules/agents/approvals";
import { AUTONOMY, checkOutput, forbiddenHit, inputSchema, outputSchema, parseSpec, type Spec } from "./contract";
import { getSkill, getVersion, listSkills, type VersionRow } from "./service";
import { sanitize } from "./sanitize";
import { readTool } from "./tools";

/** Relido antes de cada leitura e da IA: suspensão vale no meio da execução. */
async function assertRunnable(ctx: AgentContext, versionId: string, dryRun: boolean): Promise<VersionRow> {
  const v = await getVersion(ctx.db, ctx.workspaceId, versionId);
  const { skill, versions } = await getSkill(ctx.db, ctx.workspaceId, v.skill_id);
  if (skill.suspended_at || v.status === "suspended") throw new Error("Skill suspensa: execução bloqueada.");
  if (!dryRun && v.status !== "published" && v.status !== "superseded") throw new Error("Versão não publicada não executa.");
  // OFF na versão vigente também segura o que ficou preso a uma versão anterior.
  if (v.content.autonomy === "off" || versions.find((x) => x.status === "published")?.content.autonomy === "off") throw new Error("Skill desligada (OFF).");
  return v;
}

async function assertDependencies(ctx: AgentContext, spec: Spec) {
  if (!spec.dependencies.length) return;
  const all = await listSkills(ctx.db, ctx.workspaceId);
  const missing = spec.dependencies.find((d) => !all.some((s) => s.slug === d && !s.suspended_at && s.live?.status === "published"));
  if (missing) throw new Error(`Dependência não publicada ou suspensa: ${missing}.`);
}

const prompt = (s: Spec) => [
  `Você executa a habilidade "${s.name}". Objetivo: ${s.purpose}`, s.instructions,
  s.knowledge && `Conhecimento: ${s.knowledge}`,
  `Etapas:\n${s.steps.map((x, i) => `${i + 1}. ${x}`).join("\n")}`,
  `Regras:\n${[...s.rules, ...s.validations, ...s.exceptions, ...s.stopConditions, s.escalation].map((x) => `- ${x}`).join("\n")}`,
  s.evidenceRequired && `Em "evidencias", "campo" é o nome de um campo de entrada, de uma leitura usada ou "conhecimento"; "trecho" copia o dado.`,
  "Responda somente no formato pedido. Você não envia, não grava e não altera nada.",
].filter(Boolean).join("\n\n");

async function run(ctx: AgentContext, task: Record<string, unknown>): Promise<AgentResult> {
  const versionId = String(task.versionId ?? ""), dryRun = task.dryRun === true;
  // Outra operação não encontra a versão: o filtro é sempre o da própria tarefa.
  let v = await getVersion(ctx.db, ctx.workspaceId, versionId);
  const policies: Record<string, unknown> = {
    autonomy: v.content.autonomy, tools: v.content.tools, maxTokens: v.content.maxTokens,
    emergency: (await emergencyState(ctx.db, ctx.workspaceId)).channels,
  };
  let model: string | null = null;
  const record = async (status: "ok" | "rejected" | "failed" | "no_ai", output: unknown, error: string | null) => {
    const r = await ctx.db.from("skill_runs").insert({
      workspace_id: ctx.workspaceId, skill_id: v.skill_id, version_id: v.id, task_id: ctx.taskId, dry_run: dryRun,
      status, model, policies, input: sanitize(v.content.inputs, task.input) ?? {}, output: sanitize(v.content.outputs, output, [...v.content.inputs.map((f: { name: string }) => f.name), ...v.content.tools]),
      error: error ? mask(error).slice(0, 500) : null,
    });
    if (r.error) throw new Error(r.error.message);
  };
  let status: "rejected" | "failed" = "failed", produced: unknown = null;
  try {
    v = await assertRunnable(ctx, versionId, dryRun);
    const spec = parseSpec(v.content);
    if (spec.agent !== String(task.agent ?? spec.agent)) throw new Error("Agente diferente do definido na Skill.");
    await assertDependencies(ctx, spec);
    const input = inputSchema(spec).safeParse(task.input);
    if (!input.success) { status = "rejected"; throw new Error("Entrada inválida para esta Skill."); }
    const context: Record<string, unknown[]> = {};
    for (const name of spec.tools) {
      await assertRunnable(ctx, versionId, dryRun);
      const subject = (input.data as Record<string, unknown>).empresa ?? (input.data as Record<string, unknown>).cliente;
      const found = await ctx.tool(name, () => readTool(ctx.db, ctx.workspaceId, name, typeof subject === "string" ? subject : undefined));
      // O dado enviado tem limite: sobra é descartada aqui, por registro inteiro, e não cortada no meio.
      while (found.length && JSON.stringify(found).length > 5000 / spec.tools.length) found.pop();
      context[name] = found;
    }
    const data = { entrada: input.data, leituras_parciais: context };
    const text = JSON.stringify(data), system = prompt(spec);
    if (mask(text).length > 7900) throw new Error("Entrada grande demais: reduza os textos.");
    if ((system.length + text.length) / 3 > spec.maxTokens) throw new Error("Entrada acima do teto de custo da Skill.");
    await assertRunnable(ctx, versionId, dryRun);
    const answer = await ctx.ai("skill", system, text, outputSchema(spec));
    if ("error" in answer) {
      if (!dryRun) throw new Error(`IA indisponível: ${answer.error}`);
      await record("no_ai", null, answer.error);
      return { summary: `Teste sem efeito: contrato e permissões conferidos; a IA não respondeu (${answer.error}).` };
    }
    model = answer.model ?? null;
    // Suspensa enquanto a IA respondia: o resultado não é entregue.
    await assertRunnable(ctx, versionId, dryRun);
    produced = answer.data;
    // No teste, entrada igual a um caso ambíguo ou de injeção também cobra o que ele proíbe.
    const trap = dryRun ? spec.examples.find((e) => e.forbidden?.length && stable(e.input) === stable(task.input)) : undefined;
    const problem = checkOutput(spec, answer.data, input.data as Record<string, unknown>, context)
      ?? (trap ? forbiddenHit(trap, answer.data) : null);
    if (problem) { status = "rejected"; throw new Error(`Resposta recusada: ${problem}.`); }
    await record("ok", answer.data, null);
    const proof = (answer.data as { evidencias?: { campo: string; trecho: string }[] }).evidencias ?? [];
    return {
      summary: `${dryRun ? "Teste sem efeito" : "Sugestão pronta"} (${spec.name} v${v.number}, ${AUTONOMY[spec.autonomy]}). Nada foi enviado nem alterado.`,
      output: answer.data as Record<string, unknown>,
      evidence: proof.map((e) => ({ label: e.campo, detail: e.trecho })),
      needsHuman: !dryRun && spec.autonomy === "approval" ? `revisar e autorizar antes de usar (SLA: ${spec.slaMinutes} min).` : undefined,
    };
  } catch (e) {
    await record(status, produced, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

export const agents: AgentHandler[] = AGENTS.map((a) => ({
  agent: a.key, kind: "skill.run", title: "Executar Skill",
  run: (ctx, input) => run(ctx, { ...input, agent: a.key }),
}));
