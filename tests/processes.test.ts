import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { executeTask, retryTask, MAX_ATTEMPTS, type Deps } from "@/modules/agents/runtime";
import type { AiDeps } from "@/modules/ai/client";
import { HANDLERS } from "@/modules/agents/handlers";
import { PROCESS_CATALOG } from "@/modules/processes/catalog";
import { delegability, specSchema, validateSpec, type ProcessSpec, type Step } from "@/modules/processes/contract";
import {
  actionOptions, confirmStep, createProcess, installProcesses, known, listProcesses, listRuns, processMetrics,
  getProcess, publishVersion, saveBaseline, saveDraft, scheduleProcesses, setState, startProcess,
} from "@/modules/processes/service";
import { anonymizeSubject } from "@/modules/privacy/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient;
type Tenant = { ws: string; user: string };
let A: Tenant, B: Tenant;

const noAi = () => ({ limit: 0, fetch, used: async () => 0, record: async () => {} }) as AiDeps;
/** Falha injetada só no teste: troca o executor real de um tipo. */
let broken = new Set<string>();
const deps: Deps = {
  ai: noAi,
  handlers: HANDLERS.map((h) => ({ ...h, run: async (ctx, input) => {
    if (broken.has(h.kind)) throw new Error("falha simulada");
    return h.run(ctx, input);
  } })),
};
const rows = async <T>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

/** Esvazia a fila como o worker: executa o que estiver pronto até não haver mais avanço. */
async function drain() {
  for (let i = 0; i < 12; i++) {
    const queued = await rows<{ id: string }>("select id from agent_tasks where status = 'queued' order by priority desc, created_at");
    let moved = false;
    for (const t of queued) {
      const r = await executeTask(db, t.id, deps);
      if (["done", "failed", "waiting_approval", "waiting_human", "cancelled", "queued"].includes(r)) moved = true;
    }
    if (!moved) return;
  }
}
const s = (key: string, type: Step["type"], action = "", dependsOn: string[] = [], extra: Partial<Step> = {}): Step =>
  ({ key, title: `Etapa ${key}`, type, action, dependsOn, input: {}, optional: false, ...extra });
const spec = (over: Partial<ProcessSpec> = {}): ProcessSpec => specSchema.parse({
  ...PROCESS_CATALOG[0].spec, name: "Processo de teste", autonomy: "approval",
  delegation: { recurring: true, documented: true, computer: true, detectable: true, commitment: true },
  steps: [
    s("a", "agent", "quality:quality.check"),
    s("b", "agent", "director:director.plan"),
    s("ok", "approval", "", ["a", "b"]),
    s("fim", "human", "", ["ok"]),
  ], ...over,
});
let n = 0;
async function publish(t: Tenant, value: ProcessSpec) {
  const p = await createProcess(db, t.ws, `p-${++n}`, value, t.user);
  await publishVersion(db, t.ws, p.versionId, t.user);
  await setState(db, t.ws, p.processId, "active");
  return p.processId;
}
const go = async (t: Tenant, id: string, dryRun = false) => {
  const r = await startProcess(db, t.ws, id, { trigger: "manual", slot: `m-${++n}`, userId: t.user, dryRun });
  await drain();
  return r;
};
const runOf = async (t: Tenant, id: string, runId: string) => (await listRuns(db, t.ws, id)).find((r) => r.id === runId)!;
const byKey = (run: Awaited<ReturnType<typeof runOf>>) => Object.fromEntries(run.steps.map((x) => [x.input.step!, x]));
const decide = async (t: Tenant, taskId: string, ok = true) => {
  await asUser(pg, t.user, () => pg.query("select public.decide_approval(id, $2, content_hash) from approvals where subject = $1 and status = 'pending'", [taskId, ok]));
  await scheduleProcesses(db);
  await drain();
};

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  A = await seedWorkspace(pg, "proc-a");
  B = await seedWorkspace(pg, "proc-b");
});

describe("contrato", () => {
  it("recusa ciclo, ação fora da lista e autonomia acima do recomendado", async () => {
    const k = await known(db, A.ws);
    expect(actionOptions().map((a) => a.value)).not.toContain("director:director.cycle");
    expect(() => validateSpec(spec({ steps: [s("a", "human", "", ["b"]), s("b", "human", "", ["a"])] }), k)).toThrow(/circular/);
    expect(() => validateSpec(spec({ steps: [s("a", "agent", "director:director.cycle")] }), k)).toThrow(/não permitida/);
    expect(() => validateSpec(spec({ autonomy: "auto_limited" }), k)).toThrow(/Autonomia acima/);
    expect(delegability({ recurring: true, documented: true, computer: false, detectable: true, commitment: false }, "low").max).toBe("off");
  });
  it("o inventário inteiro é válido, entra desligado e não duplica", async () => {
    expect(await installProcesses(db, B.ws, B.user)).toBe(PROCESS_CATALOG.length);
    expect(await installProcesses(db, B.ws, B.user)).toBe(0);
    const k = await known(db, B.ws);
    for (const p of await listProcesses(db, B.ws)) {
      expect(p.state).toBe("off");
      expect(() => validateSpec(p.latest.content, k)).not.toThrow();
    }
  });
});

describe("execução no runtime", () => {
  it("roda etapas paralelas, pede aprovação, espera a pessoa e não duplica tarefas", async () => {
    const id = await publish(A, spec());
    const { runId, taskId } = await go(A, id);
    let run = await runOf(A, id, runId);
    expect(byKey(run).a.status).toBe("done");
    expect(byKey(run).b.status).toBe("done");
    expect(byKey(run).ok.status).toBe("waiting_approval");
    expect(byKey(run).fim.status).toBe("queued");
    expect(byKey(run).fim.depends_on).toEqual([byKey(run).ok.id]);
    expect(run.status).toBe("waiting");

    await decide(A, byKey(run).ok.id);
    run = await runOf(A, id, runId);
    expect(byKey(run).ok.status).toBe("done");
    expect(byKey(run).fim.status).toBe("waiting_human");
    await confirmStep(db, A.ws, byKey(run).fim.id, A.user);
    await drain();
    expect((await runOf(A, id, runId)).status).toBe("done");
    const count = await rows<{ n: number }>("select count(*)::int as n from agent_tasks where parent_task_id = $1", [taskId]);
    expect(count[0].n).toBe(4);
  });

  it("marcar a aprovação como feita sem decidir não libera a etapa seguinte", async () => {
    const id = await publish(A, spec());
    const { runId } = await go(A, id);
    const ok = byKey(await runOf(A, id, runId)).ok.id;
    await pg.query("update agent_tasks set status = 'done' where id = $1", [ok]);
    await drain();
    const run = await runOf(A, id, runId);
    expect(byKey(run).fim.status).not.toBe("done");
    expect(byKey(run).fim.error).toMatch(/aprovação/);
  });

  it("reprovação falha a execução e nova versão invalida a aprovação dada", async () => {
    const id = await publish(A, spec());
    const first = await go(A, id);
    await decide(A, byKey(await runOf(A, id, first.runId)).ok.id, false);
    expect((await runOf(A, id, first.runId)).status).toBe("failed");

    const second = await go(A, id);
    const ok = byKey(await runOf(A, id, second.runId)).ok.id;
    await asUser(pg, A.user, () => pg.query("select public.decide_approval(id, true, content_hash) from approvals where subject = $1 and status = 'pending'", [ok]));
    const version = await saveDraft(db, A.ws, id, spec({ objective: "Outro objetivo" }), A.user);
    await publishVersion(db, A.ws, version, A.user);
    await scheduleProcesses(db);
    await drain();
    const run = await runOf(A, id, second.runId);
    expect(byKey(run).ok.status).toBe("waiting_approval");
    expect(run.version_id).not.toBe(version);
  });

  it("falha, tenta de novo sozinho e retoma as etapas bloqueadas", async () => {
    const id = await publish(A, spec());
    broken = new Set(["process:quality.check"]);
    const { runId } = await go(A, id);
    let run = await runOf(A, id, runId);
    expect(byKey(run).a).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
    expect(byKey(run).ok.status).toBe("failed");
    broken = new Set();
    await retryTask(db, A.ws, byKey(run).a.id, A.user);
    await drain();
    run = await runOf(A, id, runId);
    expect(byKey(run).a.status).toBe("done");
    expect(byKey(run).ok.status).toBe("waiting_approval");
  });

  it("condição falsa pula o ramo sem falhar", async () => {
    const id = await publish(A, spec({ autonomy: "suggest", steps: [
      s("a", "agent", "quality:quality.check"),
      s("se", "gate", "", ["a"], { when: { from: "a", field: "issues", op: "gt0" } }),
      s("tratar", "human", "", ["se"]),
    ] }));
    const { runId } = await go(A, id);
    const run = await runOf(A, id, runId);
    expect(byKey(run).tratar.output).toEqual({ skipped: true });
    expect(run.status).toBe("done");
    expect((await processMetrics(db, A.ws, (await getProcess(db, A.ws, id)).process)).interventions).toBe(0);
  });

  it("teste não chama o executor real; pausar segura, retomar segue e desligar cancela", async () => {
    const id = await publish(A, spec({ autonomy: "suggest", steps: [s("a", "agent", "quality:quality.check"), s("fim", "human", "", ["a"])] }));
    broken = new Set(["process:quality.check"]);
    const test = await go(A, id, true);
    broken = new Set();
    expect((await runOf(A, id, test.runId)).status).toBe("done");

    const real = await startProcess(db, A.ws, id, { trigger: "manual", slot: "pausa", userId: A.user });
    await setState(db, A.ws, id, "paused");
    await drain();
    expect(byKey(await runOf(A, id, real.runId)).a.status).toBe("waiting_human");
    await setState(db, A.ws, id, "active");
    await drain();
    let run = await runOf(A, id, real.runId);
    expect(byKey(run).fim.status).toBe("waiting_human");

    await setState(db, A.ws, id, "off");
    run = await runOf(A, id, real.runId);
    expect(run.status).toBe("cancelled");
    expect(byKey(run).fim.status).toBe("cancelled");
    await expect(startProcess(db, A.ws, id, { trigger: "manual", slot: "x", userId: A.user })).rejects.toThrow(/Ligue/);
  });
});

describe("agenda, métrica e isolamento", () => {
  it("a mesma janela gera uma execução só; agente desligado impede ligar", async () => {
    const value = spec({ autonomy: "suggest", trigger: { type: "schedule", everyHours: 24 }, steps: [s("a", "agent", "quality:quality.check")] });
    const p = await createProcess(db, A.ws, "agendado", value, A.user);
    await publishVersion(db, A.ws, p.versionId, A.user);
    await expect(setState(db, A.ws, p.processId, "active")).rejects.toThrow(/Ligue o agente/);
    await pg.query("insert into agent_configs (workspace_id, agent, enabled, autonomy) values ($1,'quality',true,'suggest'), ($1,'director',true,'suggest')", [A.ws]);
    await setState(db, A.ws, p.processId, "active");
    const at = new Date("2026-12-26T12:00:00Z");
    await scheduleProcesses(db, at);
    await pg.query("update processes set next_run_at = null where id = $1", [p.processId]);
    await scheduleProcesses(db, at);
    await drain();
    const runs = await listRuns(db, A.ws, p.processId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: "schedule", status: "done" });
    // Etapa agendada não é "pedido manual": sem nome de operador.
    expect((await rows<{ created_by: string | null }>("select created_by from agent_tasks where id = $1", [runs[0].steps[0].id]))[0].created_by).toBeNull();
  });

  it("evento dispara uma vez por lead", async () => {
    const id = await publish(A, spec({ autonomy: "suggest", trigger: { type: "event", event: "lead.novo" }, maxOpenRuns: 5, steps: [s("a", "human")] }));
    const stage = (await rows<{ id: string }>("select id from funnel_stages where workspace_id = $1 limit 1", [A.ws]))[0]?.id
      ?? (await rows<{ id: string }>("insert into funnel_stages (workspace_id, name, position) values ($1,'Novo',1) returning id", [A.ws]))[0].id;
    const company = (await rows<{ id: string }>("insert into companies (workspace_id, name) values ($1,'Empresa de teste') returning id", [A.ws]))[0].id;
    await pg.query("insert into opportunities (workspace_id, company_id, stage_id, title, signal_reason) values ($1,$2,$3,'Lead','teste')", [A.ws, company, stage]);
    await scheduleProcesses(db);
    await scheduleProcesses(db);
    expect(await listRuns(db, A.ws, id)).toHaveLength(1);
  });

  it("só estima tempo poupado com referência informada", async () => {
    const id = await publish(A, spec({ autonomy: "suggest", steps: [s("a", "human")] }));
    const { runId } = await go(A, id);
    await confirmStep(db, A.ws, byKey(await runOf(A, id, runId)).a.id, A.user);
    await drain();
    const before = await processMetrics(db, A.ws, (await getProcess(db, A.ws, id)).process);
    expect(before).toMatchObject({ runs: 1, done: 1, interventions: 1, savedMinutes: null, avoidedCents: null });
    await saveBaseline(db, A.ws, id, { manualMinutes: 30, interventionMinutes: 5, hourlyCostCents: 6000, source: "cronometrado", userId: A.user });
    const after = await processMetrics(db, A.ws, (await getProcess(db, A.ws, id)).process);
    expect(after).toMatchObject({ savedMinutes: 25, avoidedCents: 2500, reworked: 0 });
  });

  it("outra operação não enxerga nem altera; versão publicada é imutável", async () => {
    const id = await publish(A, spec());
    await expect(getProcess(db, B.ws, id)).rejects.toThrow(/não encontrado/);
    await expect(setState(db, B.ws, id, "off")).rejects.toThrow(/não encontrado/);
    const seen = await asUser(pg, B.user, () => pg.query("select 1 from processes where id = $1", [id]));
    expect(seen.rows).toHaveLength(0);
    await expect(pg.query("update process_versions set content = '{}' where process_id = $1", [id])).rejects.toThrow(/imutável/);
  });
});

describe("pendências e publicação", () => {
  it("aprovação vencida ou revogada é pedida de novo; nova tentativa após reprovação fica aguardando", async () => {
    const id = await publish(A, spec());
    const { runId } = await go(A, id);
    const ok = byKey(await runOf(A, id, runId)).ok.id;
    const pending = async () => (await rows("select 1 from approvals where subject = $1 and status = 'pending' and expires_at > now()", [ok])).length;
    await pg.query("update approvals set expires_at = now() - interval '1 hour' where subject = $1", [ok]);
    await scheduleProcesses(db);
    await drain();
    expect(await pending()).toBe(1);
    await pg.query("update approvals set status = 'revoked' where subject = $1", [ok]);
    await scheduleProcesses(db);
    await drain();
    expect(await pending()).toBe(1);
    await decide(A, ok, false);
    await retryTask(db, A.ws, ok, A.user);
    await drain();
    await scheduleProcesses(db);
    expect(byKey(await runOf(A, id, runId)).ok.status).toBe("waiting_approval");
  });

  it("falha opcional conclui; desligar preserva o histórico de falha", async () => {
    const id = await publish(A, spec({ autonomy: "suggest", steps: [s("a", "agent", "quality:quality.check", [], { optional: true }), s("b", "agent", "director:director.plan")] }));
    broken = new Set(["process:quality.check"]);
    const first = await go(A, id);
    expect((await runOf(A, id, first.runId)).status).toBe("done");
    broken = new Set(["process:director.plan"]);
    const second = await go(A, id);
    broken = new Set();
    await setState(db, A.ws, id, "off");
    expect((await runOf(A, id, second.runId)).status).toBe("failed");
  });

  it("processo ligado não aceita publicar versão desligada; junção com condição é recusada", async () => {
    const id = await publish(A, spec({ autonomy: "suggest", steps: [s("a", "human")] }));
    const version = await saveDraft(db, A.ws, id, spec({ autonomy: "off", steps: [s("a", "human")] }), A.user);
    await expect(publishVersion(db, A.ws, version, A.user)).rejects.toThrow(/Desligue o processo/);
    expect((await getProcess(db, A.ws, id)).live!.number).toBe(1);
    const k = await known(db, A.ws);
    expect(() => validateSpec(spec({ steps: [
      s("a", "human"), s("b", "human"), s("se", "gate", "", ["a"], { when: { from: "a", field: "x", op: "gt0" } }), s("j", "human", "", ["se", "b"]),
    ] }), k)).toThrow(/não junte/);
  });
});

describe("privacidade", () => {
  it("anonimizar troca o nome do titular também nas regras de um processo publicado", async () => {
    const id = await publish(A, spec({ handoff: "Falar com Joaquina Testadora" }));
    const contact = (await rows<{ id: string }>(
      "insert into contacts (workspace_id, name, source) values ($1,'Joaquina Testadora','teste') returning id", [A.ws]))[0].id;
    await anonymizeSubject(db, A.ws, contact, { removeFiles: false });
    const { live } = await getProcess(db, A.ws, id);
    expect(live!.content.handoff).not.toContain("Joaquina");
    expect(live!.content_hash).toMatch(/^anonimizado:/);
  });
});
