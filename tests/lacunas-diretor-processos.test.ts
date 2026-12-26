/** Lacunas de R3-01, R3-02 e R3-18: escalonamento, fuso, replanejamento, bloqueio, receita em risco e registro de Skill. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { collect } from "@/modules/alerts/collect";
import { generateBriefing } from "@/modules/director/briefing";
import { decideItem, MAX_ROUNDS, replan, unblockItem } from "@/modules/director/decisions";
import { PROCESS_CATALOG } from "@/modules/processes/catalog";
import { occurrence } from "@/modules/processes/contract";
import { escalateOverdue } from "@/modules/processes/escalation";
import { completeProcesses, createProcess, getProcess, processMetrics, publishVersion, setState, startProcess } from "@/modules/processes/service";
import { weeklyReview } from "@/modules/director/review";
import { installCatalog } from "@/modules/skills/service";
import { shape, traced, type ActiveSkill } from "@/modules/skills/active";
import { executeTask, type Deps } from "@/modules/agents/runtime";
import { HANDLERS } from "@/modules/agents/handlers";
import type { AiDeps } from "@/modules/ai/client";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string, user: string, stage: string;
const q = async <T>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const deps: Deps = { handlers: HANDLERS, ai: () => ({ limit: 0, fetch, used: async () => 0, record: async () => {} }) as AiDeps };
const now = new Date();
const later = (hours: number) => new Date(now.getTime() + hours * 3600_000);
const dayOf = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "lacunas"));
  stage = (await q<{ id: string }>("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Oportunidade',0,'open') returning id", [ws]))[0].id;
}, 60_000);

it("agenda usa o fuso informado", () => {
  const at = new Date("2026-11-16T12:30:00Z");
  const t = { every: "daily" as const, time: "09:00" };
  expect(occurrence(t, at).slot).toBe("diario:2026-11-16");
  expect(occurrence(t, at, "America/Manaus").slot).toBe("diario:2026-11-15");
});

describe("processos", () => {
  it("prazo vencido vira uma tarefa só e fecha quando a etapa termina", async () => {
    const spec = { ...PROCESS_CATALOG.find((c) => c.slug === "lead-recebido")!.spec, trigger: { type: "manual" as const } };
    const p = await createProcess(db, ws, "prazo", spec, user);
    await publishVersion(db, ws, p.versionId, user);
    await setState(db, ws, p.processId, "active");
    await startProcess(db, ws, p.processId, { trigger: "manual", slot: "a", userId: user });
    for (let i = 0; i < 4; i++)
      for (const t of await q<{ id: string }>("select id from agent_tasks where status='queued'")) await executeTask(db, t.id, deps);
    expect(await escalateOverdue(db, now)).toBe(0);
    // Só a etapa que espera a pessoa; a seguinte, parada na fila, não conta.
    expect(await escalateOverdue(db, later(10))).toBe(1);
    expect(await escalateOverdue(db, later(11))).toBe(0);
    const findings = await collect(db, ws, "America/Sao_Paulo", later(10));
    expect(findings.find((f) => f.category === "sla_overdue")?.title).toContain("1 tarefa");
    await q("update agent_tasks set status='done' where status='waiting_human'");
    await escalateOverdue(db, later(12));
    expect(await q("select id from tasks where dedupe_key like 'process-overdue:%' and done_at is null")).toHaveLength(0);
    // Só regras: custo conhecido (zero). Sem execução concluída, não informado.
    const { process } = await getProcess(db, ws, p.processId);
    expect((await processMetrics(db, ws, process)).costPerRunMicros).toBeNull();
  });

  it("o prazo da etapa seguinte conta da vez dela; custo de IA sem registro não vira zero", async () => {
    const spec = { ...PROCESS_CATALOG.find((c) => c.slug === "lead-recebido")!.spec, trigger: { type: "manual" as const } };
    await q("update agent_tasks set status='done' where status='queued'");
    const p = await createProcess(db, ws, "vez", spec, user);
    await publishVersion(db, ws, p.versionId, user);
    await setState(db, ws, p.processId, "active");
    const run = await startProcess(db, ws, p.processId, { trigger: "manual", slot: "v", userId: user });
    for (const t of await q<{ id: string }>("select id from agent_tasks where status='queued'")) await executeTask(db, t.id, deps);
    const [first, second] = await q<{ id: string }>("select id from agent_tasks where parent_task_id=$1 order by cardinality(depends_on)", [run.taskId]);
    await q("update agent_tasks set status='done', finished_at=$2 where id=$1", [first.id, later(30).toISOString()]);
    await q("update agent_tasks set status='waiting_human' where id=$1", [second.id]);
    expect(await escalateOverdue(db, later(31))).toBe(0);
    expect(await escalateOverdue(db, later(35))).toBe(1);

    await q("update agent_tasks set status='done' where id=$1", [second.id]);
    const { process } = await getProcess(db, ws, p.processId);
    const log = (tokens: number) => q("insert into agent_runs (workspace_id,task_id,agent,config_version,tokens) values ($1,$2,'director',0,$3)", [ws, first.id, tokens]);
    await log(0);
    expect((await processMetrics(db, ws, process)).costPerRunMicros).toBe(0);
    await log(100);
    expect((await processMetrics(db, ws, process)).costPerRunMicros).toBeNull();
  });

  it("completa a descrição de quem já instalou sem mexer na versão publicada", async () => {
    const old = { ...PROCESS_CATALOG.find((c) => c.slug === "qualidade")!.spec, sla: "", kpi: "", inputs: "", outputs: "", handoff: "" };
    const p = await createProcess(db, ws, "qualidade", old, user);
    await publishVersion(db, ws, p.versionId, user);
    expect(await completeProcesses(db, ws, user)).toBe(1);
    expect(await completeProcesses(db, ws, user)).toBe(0);
    const found = await getProcess(db, ws, p.processId);
    expect(found.live!.content.sla).toBe("");
    expect(found.latest.status).toBe("draft");
    expect(found.latest.content.sla).not.toBe("");
  });

  it("todo o catálogo tem SLA, KPI, entrada, saída e handoff", () => {
    for (const c of PROCESS_CATALOG) for (const k of ["sla", "kpi", "inputs", "outputs", "handoff"] as const) expect(c.spec[k], `${c.slug}.${k}`).not.toBe("");
  });
});

describe("diretor", () => {
  const opp = async (title: string, extra = "") => (await q<{ id: string }>(
    `insert into opportunities (workspace_id,stage_id,title,signal_reason,created_at,estimated_value_cents) values ($1,$2,$3,'t',$4,500000) returning id`,
    [ws, stage, title + extra, later(-24 * 30).toISOString()]))[0].id;
  const item = async (key: string) => (await q<{ id: string; status: string; round: number; dependency: string | null; next_action: string }>(
    "select id,status,round,dependency,next_action from director_items where workspace_id=$1 and key=$2 order by day desc limit 1", [ws, key]))[0];

  it("sinal, evento e fonte novos viram item; proposta vencendo e negócio parado alertam uma vez cada", async () => {
    const stalled = await opp("Parada");
    const expiring = await opp("Vencendo");
    const quote = (await q<{ id: string }>("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'x') returning id", [ws, expiring]))[0].id;
    await q("insert into quote_versions (workspace_id,quote_id,version,status,total_cents,valid_until,published_at) values ($1,$2,1,'published',900000,$3,now())", [ws, quote, dayOf(2)]);
    await q("insert into signals (workspace_id,kind,company_name,description,source_name,dedupe_key,priority) values ($1,'fair','Acme','feira nova','x','s1',80)", [ws]);
    await q("insert into signal_sources (workspace_id,kind,name) values ($1,'rss','Fonte Y')", [ws]);
    await q("insert into calendar_events (workspace_id,name,year,month,starts_on,source_name) values ($1,'Feira Z',$2,$3,$4,'x')",
      [ws, Number(dayOf(20).slice(0, 4)), Number(dayOf(20).slice(5, 7)), dayOf(20)]);
    const saved = await generateBriefing(db, ws, now);
    expect(saved).not.toBeNull();
    const keys = (await q<{ key: string }>("select key from director_items where workspace_id=$1", [ws])).map((r) => r.key.split(":")[0]);
    for (const k of ["signal", "source", "event", "opp"]) expect(keys).toContain(k);
    const risk = (await collect(db, ws, "America/Sao_Paulo", now)).filter((f) => f.category === "revenue_risk");
    expect(risk).toHaveLength(1);
    expect(risk[0].ids.sort()).toEqual([stalled, expiring].sort());
    const reasons = (await q<{ reasons: { reason: string; factor: string }[] }>("select reasons from director_items where key=$1", [`opp:${expiring}`]))[0].reasons;
    expect(JSON.stringify(reasons)).toContain("Proposta vence");
    // Sem amostra no histórico não há probabilidade.
    expect(reasons.some((r) => r.factor === "probabilidade")).toBe(false);
  });

  it("falha depois da aprovação replaneja uma vez, até o limite", async () => {
    const task = (await q<{ id: string }>("insert into agent_tasks (workspace_id,agent,kind,title,status,finished_at) values ($1,'quality','quality.check','Conferir','failed',$2) returning id",
      [ws, later(-1).toISOString()]))[0].id;
    await generateBriefing(db, ws, now);
    const key = `agent:${task}`;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      expect(await decideItem(db, ws, (await item(key)).id, "approve", user, "")).toBe(true);
      expect(await replan(db, ws)).toBe(0); // a falha é anterior à aprovação
      await q("update agent_tasks set status='failed', finished_at=$2 where id=$1", [task, later(round).toISOString()]);
      expect(await replan(db, ws)).toBe(1);
      expect(await replan(db, ws)).toBe(0);
      expect(await item(key)).toMatchObject({ status: "returned", round });
    }
    await generateBriefing(db, ws, now);
    expect((await item(key)).next_action).toBe("Tratar como tarefa de pessoa");
    expect(await decideItem(db, ws, (await item(key)).id, "approve", user, "")).toBe(true);
    expect((await q<{ status: string }>("select status from agent_tasks where id=$1", [task]))[0].status).toBe("failed");
    expect((await q("select crm_task_id from director_items where key=$1 and crm_task_id is not null", [key]))).toHaveLength(1);
  });

  it("devolver não gasta o limite de falhas", async () => {
    const task = (await q<{ id: string }>("insert into agent_tasks (workspace_id,agent,kind,title,status,finished_at) values ($1,'quality','quality.check','Devolvida','failed',now()) returning id", [ws]))[0].id;
    await generateBriefing(db, ws, now);
    const key = `agent:${task}`;
    const act = async (a: "return" | "approve") => expect(await decideItem(db, ws, (await item(key)).id, a, user, "ajustar")).toBe(true);
    await act("return");
    await act("approve");
    await q("update agent_tasks set status='failed' where id=$1", [task]);
    await act("return");
    await act("approve");
    expect((await q<{ status: string }>("select status from agent_tasks where id=$1", [task]))[0].status).toBe("queued");
    await q("update agent_tasks set status='done' where id=$1", [task]);
  });

  it("com amostra no histórico a probabilidade calibrada entra", async () => {
    const lost = (await q<{ id: string }>("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Perdida',2,'lost') returning id", [ws]))[0].id;
    for (let i = 0; i < 40; i++) {
      const id = (await q<{ id: string }>(`insert into opportunities (workspace_id,stage_id,title,signal_reason,created_at,loss_reason)
        values ($1,$2,$3,'t',$4,'preço') returning id`, [ws, lost, `Decidida ${i}`, later(-24 * 60).toISOString()]))[0].id;
      const quote = (await q<{ id: string }>("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'x') returning id", [ws, id]))[0].id;
      await q("insert into quote_versions (workspace_id,quote_id,version,status,total_cents,valid_until,published_at) values ($1,$2,1,'published',100000,'2099-01-01',$3)",
        [ws, quote, later(-24 * 50).toISOString()]);
    }
    await generateBriefing(db, ws, now);
    const all = await q<{ reasons: { factor: string }[] }>("select reasons from director_items where workspace_id=$1 and day=(select max(day) from director_items)", [ws]);
    expect(all.some((r) => r.reasons.some((x) => x.factor === "probabilidade"))).toBe(true);
  });

  it("resolver bloqueio não passa por cima da regra", async () => {
    const id = await opp("Bloqueada");
    await q("update opportunities set needs_triage=true, score_detail=$2 where id=$1", [id, JSON.stringify({ blocks: ["Aguardando triagem da carteira"] })]);
    await generateBriefing(db, ws, now);
    const found = await item(`opp:${id}`);
    expect(found.dependency).not.toBeNull();
    expect(await unblockItem(db, ws, found.id, user, "conferido")).toContain("triagem");
    await q("update opportunities set needs_triage=false where id=$1", [id]);
    expect(await unblockItem(db, ws, found.id, user, "triagem feita")).toBeNull();
    expect((await item(`opp:${id}`)).dependency).toBeNull();
  });
});

it("registro de Skill em fluxo guarda a forma, sem dado pessoal", async () => {
  const saved: Record<string, unknown>[] = [];
  const audit = { from: () => ({ insert: async (row: Record<string, unknown>) => { saved.push(row); return { error: null }; } }) } as unknown as SupabaseClient;
  const skill = { slug: "s", skillId: "1", versionId: "2", number: 1, name: "S", autonomy: "suggest", maxTokens: 1000, guidance: "" } as ActiveSkill;
  const run = traced(audit, "w", skill, "attendance", async (data: unknown) => ({ reply: "Olá Maria, 11 99999-0000", handoff: !data }));
  await run.fn!({ nome: "Maria", mensagem: "meu telefone é 11 99999-0000", quantidade: 200 });
  expect(saved[0].input).toEqual({ argumentos: [{ nome: "texto (5 caracteres)", mensagem: "texto (28 caracteres)", quantidade: "número" }] });
  expect(JSON.stringify(saved[0])).not.toMatch(/Maria|99999/);
  expect(shape('{"a":true}')).toEqual({ a: true });
});

it("SLA de Skill estourado entra no alerta e a melhoria de processo chega à revisão do diretor", async () => {
  await installCatalog(db, ws, user);
  const v = (await q<{ id: string }>("select id from skill_versions where workspace_id=$1 limit 1", [ws]))[0].id;
  const task = (await q<{ id: string }>(`insert into agent_tasks (workspace_id,agent,kind,title,status,input,created_at)
    values ($1,'director','skill.run','Skill de teste','waiting_human',$2,'2026-01-01') returning id`, [ws, JSON.stringify({ versionId: v, dryRun: false })]))[0].id;
  const late = (await collect(db, ws, "America/Sao_Paulo", now)).find((f) => f.category === "sla_overdue" && f.title.includes("Skill"));
  expect(late?.ids).toEqual([task]);

  const p = (await q<{ id: string }>("select id from processes where slug='prazo'"))[0].id;
  for (const slot of ["b", "c", "d"]) await startProcess(db, ws, p, { trigger: "manual", slot, userId: user });
  await q("update agent_tasks set status='failed' where kind='process.start' and status='queued'");
  const review = await weeklyReview(db, ws, now);
  expect(review!.suggestions!.map((s) => s.text).join()).toContain("execuções falharam");
});
