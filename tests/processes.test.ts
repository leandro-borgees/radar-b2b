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
import { installCatalog, listSkills, publishVersion as publishSkill, submitVersion, testVersion } from "@/modules/skills/service";
import { occurrence } from "@/modules/processes/contract";
import { resolveInputs } from "@/modules/processes/inputs";
import { processFromForm } from "@/modules/processes/form";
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
  ...PROCESS_CATALOG[0].spec, name: "Processo de teste", autonomy: "approval", trigger: { type: "manual" },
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
    // Os processos com Skill só publicam com a Skill publicada.
    await installCatalog(db, B.ws, B.user);
    for (const skill of (await listSkills(db, B.ws)).filter((x) => ["briefing-diretor", "analise-funil"].includes(x.slug))) {
      await testVersion(db, B.ws, skill.latest.id);
      await submitVersion(db, B.ws, skill.latest.id);
      await asUser(pg, B.user, () => pg.query("select public.decide_approval(id, true, content_hash) from approvals where subject = $1 and status = 'pending'", [skill.latest.id]));
      await publishSkill(db, B.ws, skill.latest.id, B.user);
    }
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

describe("agenda diária e semanal, eventos novos e entradas automáticas", () => {
  const daily = { type: "schedule" as const, every: "daily" as const, time: "08:00" };

  it("calcula a hora no fuso de São Paulo, inclusive na virada do dia em UTC", () => {
    // 01:30 UTC ainda é 22:30 do dia anterior em São Paulo.
    const o = occurrence({ every: "daily", time: "08:00" }, new Date("2026-11-10T01:30:00Z"));
    expect(o).toMatchObject({ slot: "diario:2026-11-09", last: new Date("2026-11-09T11:00:00Z"), next: new Date("2026-11-10T11:00:00Z") });
    // 2026-11-09 é uma segunda.
    expect(occurrence({ every: "weekly", weekday: 1, time: "09:00" }, new Date("2026-11-12T15:00:00Z")))
      .toMatchObject({ slot: "semanal:2026-11-09", next: new Date("2026-11-16T12:00:00Z") });
  });

  it("recusa agenda sem hora e semanal sem dia; o formulário preserva a agenda", async () => {
    const k = await known(db, A.ws);
    expect(() => validateSpec(spec({ trigger: { type: "schedule", every: "daily" } }), k)).toThrow(/hora/);
    expect(() => validateSpec(spec({ trigger: { type: "schedule", every: "weekly", time: "08:00" } }), k)).toThrow(/dia da semana/);
    const form = new FormData();
    for (const [key, value] of [["trigger", "schedule"], ["every", "weekly"], ["time", "07:15"], ["weekday", "0"]]) form.set(key, value);
    expect(processFromForm(form, spec())).toMatchObject({ trigger: { every: "weekly", time: "07:15", weekday: 0 } });
  });

  it("dispara só depois da hora, uma vez por dia, mesmo publicando de novo; pausa e interrupção seguram", async () => {
    await pg.query("delete from processes where workspace_id = $1", [A.ws]);
    const value = spec({ autonomy: "suggest", trigger: daily, maxOpenRuns: 5, steps: [s("a", "human")] });
    const id = await publish(A, value);
    // Ligado em 09/11 às 10h de São Paulo: a hora daquele dia já passou.
    await pg.query("update processes set activated_at = '2026-11-09T13:00:00Z' where id = $1", [id]);
    const tick = async (when: string) => { await scheduleProcesses(db, new Date(when)); return (await listRuns(db, A.ws, id)).length; };
    expect(await tick("2026-11-09T14:00:00Z")).toBe(0);
    expect(await tick("2026-11-10T10:59:00Z")).toBe(0);
    expect(await tick("2026-11-10T11:01:00Z")).toBe(1);
    expect(await tick("2026-11-10T11:02:00Z")).toBe(1);
    await saveDraft(db, A.ws, id, { ...value, trigger: { ...daily, time: "09:00" } }, A.user);
    await publishVersion(db, A.ws, (await getProcess(db, A.ws, id)).latest.id, A.user);
    await pg.query("update processes set activated_at = '2026-11-09T13:00:00Z' where id = $1", [id]);
    expect(await tick("2026-11-10T12:30:00Z")).toBe(1);
    await setState(db, A.ws, id, "paused");
    expect(await tick("2026-11-11T12:30:00Z")).toBe(1);
    await setState(db, A.ws, id, "active");
    await pg.query("insert into radar_settings (workspace_id, automations_paused) values ($1, true) on conflict (workspace_id) do update set automations_paused = true", [A.ws]);
    expect(await tick("2026-11-11T12:31:00Z")).toBe(1);
    await pg.query("update radar_settings set automations_paused = false where workspace_id = $1", [A.ws]);
    expect(await tick("2026-11-11T12:32:00Z")).toBe(2);
    await setState(db, A.ws, id, "off");
  });

  it("com parada de emergência total, o processo só faz registro interno", async () => {
    const id = await publish(A, spec({ autonomy: "suggest", trigger: daily, steps: [s("a", "human")] }));
    await pg.query("insert into emergency_stops (workspace_id, channels) values ($1, '{all}')", [A.ws]);
    await pg.query("update processes set activated_at = '2026-11-01T00:00:00Z' where id = $1", [id]);
    await scheduleProcesses(db, new Date("2026-11-12T12:00:00Z"));
    await drain();
    const [run] = await listRuns(db, A.ws, id);
    // A etapa espera uma pessoa; nenhum envio foi criado.
    expect(run.status).toBe("waiting");
    expect(await rows("select 1 from outreach_messages where workspace_id = $1", [A.ws])).toHaveLength(0);
    await pg.query("delete from emergency_stops where workspace_id = $1", [A.ws]);
    await setState(db, A.ws, id, "off");
  });

  it("evento novo usa a data em que aconteceu e não repete o que veio antes de ligar", async () => {
    const id = await publish(A, spec({ autonomy: "suggest", trigger: { type: "event", event: "pedido.ganho" }, maxOpenRuns: 5, steps: [s("a", "human")] }));
    const stage = (await rows<{ id: string }>("insert into funnel_stages (workspace_id, name, position, kind) values ($1,'Fechada',9,'won') returning id", [A.ws]))[0].id;
    const add = (won: string) => pg.query("insert into opportunities (workspace_id, stage_id, title, signal_reason, won_at) values ($1,$2,'P','teste',$3)", [A.ws, stage, won]);
    await add("2020-01-01T00:00:00Z");
    await add(new Date(Date.now() + 1000).toISOString());
    await scheduleProcesses(db);
    await scheduleProcesses(db);
    const runs = await listRuns(db, A.ws, id);
    expect(runs).toHaveLength(1);
    await setState(db, A.ws, id, "off");
  });

  it("preenche a entrada da Skill com contagens reais e recusa marcador desconhecido", async () => {
    const values = await resolveInputs(db, A.ws, { indicadores: "{{indicadores}}", etapas: "{{funil}}", livre: "texto" });
    expect(values.livre).toBe("texto");
    expect(values.indicadores).toMatch(/oportunidades em andamento/);
    expect(values.etapas).toContainEqual(expect.stringMatching(/^Fechada: 2$/));
    await expect(resolveInputs(db, A.ws, { x: "{{margem}}" })).rejects.toThrow(/desconhecida/);
  });
});
