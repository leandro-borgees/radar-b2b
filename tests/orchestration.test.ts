/** Ciclo completo do diretor, com IA e HTTP simulados, sobre o banco real das migrações. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import type { AiDeps } from "@/modules/ai/client";
import { today } from "@/lib/format";
import { dailyCap, dailyReserve, setDailyLimit } from "@/modules/agents/budget";
import { agents as cycle } from "@/modules/agents/cycle";
import { agents as core } from "@/modules/agents/core";
import { cancelTask, createTask, executeTask, retryTask, scheduleAgents, type Deps } from "@/modules/agents/runtime";
import type { AgentHandler } from "@/modules/agents/types";
import { agents as cadence } from "@/modules/cadence/agent";
import { enrichment } from "@/modules/contacts/agent";
import { agents as intel } from "@/modules/intel/agent";
import { agents as scoring } from "@/modules/scoring/agent";
import { storeSignals } from "@/modules/signals/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient;
let failSite = 0;
const site = "<a href='mailto:compras@acme.com.br'>compras@acme.com.br</a> <a href='tel:+551133334444'>(11) 3333-4444</a>";
const enrich = enrichment({
  get: async (url) => ({ url, text: site }),
  dns: { mx: async () => [{ exchange: "mx.acme.com.br" }], address: async () => ["192.0.2.1"] },
});
const flaky: AgentHandler = { ...enrich, run: (ctx, input) => {
  if (failSite > 0) { failSite--; throw new Error("site fora do ar"); }
  return enrich.run(ctx, input);
} };
const handlers = [...core, ...cycle, ...scoring, ...intel, flaky, ...cadence];
const noAi: Deps["ai"] = () => ({ limit: 0, fetch, used: async () => 0, record: async () => {} }) as AiDeps;
const deps: Deps = { handlers, ai: noAi };
const q = async <T>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
}, 60_000);

async function operation(slug: string, o: { agents?: string[]; profile?: boolean } = {}) {
  const { ws, user } = await seedWorkspace(pg, slug);
  await q("insert into funnel_stages (workspace_id, name, kind, position) values ($1,'Oportunidade','open',1)", [ws]);
  if (o.profile !== false) await q("insert into radar_settings (workspace_id, regions, priority_zones) values ($1,'{São Paulo}','{Zona Leste}')", [ws]);
  // Pesos só em contato e região: a oportunidade de teste chega à classe A e gera abordagem.
  if (o.profile !== false) await q(`update radar_settings set score_weights='{"intent":0,"icp":0,"timing":0,"value":0,"contact":1,"region":1}' where workspace_id=$1`, [ws]);
  for (const agent of o.agents ?? ["director", "market", "research", "enrichment", "quality", "prospecting"]) {
    await q("insert into agent_configs (workspace_id, agent, enabled, autonomy) values ($1,$2,true,'execute')", [ws, agent]);
  }
  await storeSignals(db, ws, [{
    kind: "inauguration", companyName: "Acme Indústria", companyDomain: "acme.com.br", description: "Nova unidade", occursOn: "2027-06-10",
    city: "São Paulo", zone: "Zona Leste", sourceName: "teste", sourceUrl: "https://exemplo.invalid/acme", evidence: "nota publicada",
    score: 80, factLevel: "confirmed", confidence: 90,
  }]);
  return { ws, user };
}
const start = (ws: string, user: string) =>
  createTask(db, ws, { agent: "director", kind: "director.cycle", title: "Ciclo", createdBy: user }).then((r) => r.id);
type Node = { id: string; kind: string; status: string; summary: string | null; error: string | null; depends_on: string[]; attempts: number };
const nodes = (root: string) => q<Node>("select id, kind, status, summary, error, depends_on, attempts from agent_tasks where parent_task_id=$1 order by created_at", [root]);
/** Faz o papel do worker: executa o que estiver pronto, até nada mais andar. */
async function drain(ws: string) {
  for (let pass = 0; pass < 30; pass++) {
    const queued = await q<{ id: string }>("select id from agent_tasks where workspace_id=$1 and status='queued' order by priority desc, created_at", [ws]);
    let moved = false;
    for (const t of queued) {
      const r = await executeTask(db, t.id, deps);
      if (!["waiting_dependency", "skipped", "paused", "busy", "daily_limit"].includes(r)) moved = true;
    }
    if (!moved) return;
  }
}

describe("ciclo do diretor", () => {
  it("vai do sinal à fila de abordagem sem recadastro, com dependências e sem efeito externo", async () => {
    const { ws, user } = await operation("ciclo");
    const root = await start(ws, user);
    await drain(ws);
    const list = await nodes(root);
    expect(list.filter((n) => n.status === "failed").map((n) => `${n.kind}: ${n.error}`)).toEqual([]);
    expect(list.map((n) => n.kind)).toEqual(["director.plan", "market.sweep", "research.icp", "research.accept", "director.dispatch", "enrichment.company",
      "quality.check", "prospecting.score", "prospecting.draft", "prospecting.cadence", "director.close"]);
    // Cada etapa (menos a primeira) depende de alguém, e só de etapas criadas antes.
    list.forEach((n, i) => {
      expect(n.depends_on.length > 0).toBe(i > 0);
      for (const d of n.depends_on) expect(list.slice(0, i).map((x) => x.id)).toContain(d);
    });
    expect((await q("select 1 from contacts where workspace_id=$1 and email='compras@acme.com.br'", [ws])).length).toBe(1);
    const opp = (await q<{ score: number; score_class: string | null }>("select score, score_class from opportunities where workspace_id=$1", [ws]))[0];
    expect(opp.score).toBeGreaterThan(0);
    const drafts = await q<{ status: string }>("select status from outreach_messages where workspace_id=$1", [ws]);
    expect(opp.score_class).toBe("A");
    expect(drafts.map((d) => d.status)).toEqual(["draft"]);
    expect((await q("select 1 from outreach_messages where workspace_id=$1 and status <> 'draft'", [ws])).length).toBe(0);
    expect(["done", "waiting_human"]).toContain(list.at(-1)!.status);
  });

  it("agentes desligados ficam fora do plano; o resto não roda sozinho", async () => {
    const { ws, user } = await operation("desligados", { agents: [] });
    const root = await start(ws, user);
    await drain(ws);
    expect((await nodes(root)).map((n) => n.kind)).toEqual(["director.plan", "director.dispatch", "director.close"]);
    expect((await q("select 1 from opportunities where workspace_id=$1", [ws])).length).toBe(0);
  });

  it("sem perfil ideal para em waiting_human com motivo e retoma ao reprocessar", async () => {
    const { ws, user } = await operation("sem-perfil", { profile: false });
    const root = await start(ws, user);
    await drain(ws);
    const held = (await nodes(root)).find((n) => n.kind === "research.accept")!;
    expect(held.status).toBe("waiting_human");
    expect(held.summary).toMatch(/Precisa de você: cadastrar segmentos/);
    expect((await nodes(root)).find((n) => n.kind === "director.dispatch")!.status).toBe("queued");
    await q("insert into radar_settings (workspace_id, priority_zones) values ($1,'{Zona Leste}')", [ws]);
    await retryTask(db, ws, held.id, user);
    await drain(ws);
    expect((await nodes(root)).find((n) => n.kind === "director.close")).toBeDefined();
  });

  it("falha passageira é tentada de novo; falha definitiva de uma empresa não derruba o ciclo", async () => {
    const a = await operation("retry");
    failSite = 1;
    const root = await start(a.ws, a.user);
    await drain(a.ws);
    let node = (await nodes(root)).find((n) => n.kind === "enrichment.company")!;
    expect([node.status === "failed", node.attempts]).toEqual([false, 2]);

    const b = await operation("definitiva");
    failSite = 3;
    const other = await start(b.ws, b.user);
    await drain(b.ws);
    node = (await nodes(other)).find((n) => n.kind === "enrichment.company")!;
    expect([node.status, node.attempts]).toEqual(["failed", 3]);
    expect((await nodes(other)).find((n) => n.kind === "prospecting.score")!.status).toBe("done");
    failSite = 0;
  });

  it("cancelar o ciclo cancela as etapas; pausa geral segura e a liberação retoma", async () => {
    const { ws, user } = await operation("cancelar");
    const root = await start(ws, user);
    expect(await executeTask(db, root, deps)).toBe("done");
    expect(await cancelTask(db, ws, root)).toBe(true);
    await drain(ws);
    expect((await nodes(root)).every((n) => n.status === "cancelled")).toBe(true);
    expect((await q("select 1 from opportunities where workspace_id=$1", [ws])).length).toBe(0);

    const second = await start(ws, user);
    expect(await executeTask(db, second, deps)).toBe("done");
    await q("update radar_settings set automations_paused=true where workspace_id=$1", [ws]);
    await drain(ws);
    expect((await nodes(second)).every((n) => n.status === "queued")).toBe(true);
    await q("update radar_settings set automations_paused=false where workspace_id=$1", [ws]);
    await drain(ws);
    expect((await nodes(second)).at(-1)!.kind).toBe("director.close");
  });

  it("suspender o agente no meio impede o passo seguinte", async () => {
    const { ws } = await operation("revogar");
    let wrote = false;
    const h: AgentHandler = { agent: "research", kind: "revoke", title: "x", run: async (ctx) => {
      await q("update agent_configs set autonomy='suggest' where workspace_id=$1 and agent='research'", [ws]);
      await ctx.tool("companies.write", async () => { wrote = true; });
      return { summary: "" };
    } };
    const { id } = await createTask(db, ws, { agent: "research", kind: "revoke", title: "Teste" });
    expect(await executeTask(db, id, { handlers: [h], ai: noAi })).toBe("failed");
    expect(wrote).toBe(false);
  });

  it("execuções concorrentes da mesma etapa: só uma roda, e o ciclo não se duplica", async () => {
    const { ws, user } = await operation("concorrente");
    const root = await start(ws, user);
    const results = await Promise.all([executeTask(db, root, deps), executeTask(db, root, deps)]);
    expect(results.filter((r) => r === "done").length).toBe(1);
    expect((await nodes(root)).length).toBe(5);
    await drain(ws);
    expect((await q("select 1 from opportunities where workspace_id=$1", [ws])).length).toBe(1);
  });

  it("agenda do diretor só cria o ciclo com autonomia de execução", async () => {
    const { ws } = await operation("agenda", { agents: ["director"] });
    const kinds = async () => (await q<{ kind: string }>("select kind from agent_tasks where workspace_id=$1 order by kind", [ws])).map((r) => r.kind);
    await q("update agent_configs set autonomy='draft', schedule_hours=24 where workspace_id=$1", [ws]);
    await scheduleAgents(db, handlers);
    expect(await kinds()).toEqual(["director.plan"]);
    await q("update agent_configs set autonomy='execute', next_run_at=null where workspace_id=$1", [ws]);
    await scheduleAgents(db, handlers);
    expect(await kinds()).toEqual(["director.cycle", "director.plan"]);
  });

  it("frentes paralelas só com o agente habilitado; a falha de uma não derruba o ciclo", async () => {
    const { ws, user } = await operation("frentes", { agents: ["attendance", "traffic", "creative", "partners", "tenders", "retention", "analyst"] });
    await q("insert into opportunities (workspace_id, title, stage_id, signal_reason, inbound_at, first_origin) select $1,'Lead', id, 'pediu orçamento', now(), '{\"channel\":\"instagram\"}' from funnel_stages where workspace_id=$1", [ws]);
    const stub = (agent: string, kind: string): AgentHandler => ({ agent, kind, title: kind, run: async () => {
      if (agent === "tenders") throw new Error("PNCP fora do ar");
      return { summary: "ok" };
    } });
    const all = [...core, ...cycle, stub("attendance", "attendance.qualify"), stub("traffic", "analyze"), stub("creative", "creative.draft"),
      stub("partners", "partners.discover"), stub("tenders", "tenders.scan"), stub("retention", "retention.scan"), stub("analyst", "analyst.report")];
    const root = await start(ws, user);
    for (let pass = 0; pass < 10; pass++) {
      for (const t of await q<{ id: string }>("select id from agent_tasks where workspace_id=$1 and status='queued' order by priority desc", [ws])) {
        await executeTask(db, t.id, { handlers: all, ai: noAi });
      }
    }
    const list = await nodes(root);
    expect(list.map((n) => n.kind).sort()).toEqual(["analyze", "analyst.report", "attendance.qualify", "creative.draft", "director.close",
      "director.dispatch", "director.plan", "partners.discover", "retention.scan", "tenders.scan"].sort());
    expect(list.find((n) => n.kind === "tenders.scan")!.status).toBe("failed");
    expect(["done", "waiting_human"]).toContain(list.find((n) => n.kind === "director.close")!.status);
    const report = (await q<{ content: { week: { channels: { channel: string; leads: number }[] } } }>(
      "select content from director_reports where workspace_id=$1 and kind='daily'", [ws]))[0];
    expect(report.content.week.channels).toMatchObject([{ channel: "instagram", leads: 1 }]);
  });

  it("etapa longa não começa sem tempo até o encerramento do processo", async () => {
    const { ws, user } = await operation("prazo", { agents: ["research"] });
    const h: AgentHandler = { agent: "research", kind: "long", title: "x", minSeconds: 260, run: async () => ({ summary: "ok" }) };
    const { id } = await createTask(db, ws, { agent: "research", kind: "long", title: "Teste", createdBy: user });
    expect(await executeTask(db, id, { handlers: [h], ai: noAi }, Date.now() + 100_000)).toBe("deferred");
    expect(await executeTask(db, id, { handlers: [h], ai: noAi }, Date.now() + 290_000)).toBe("done");
  });

  it("teto diário vale para a reserva da pesquisa web", async () => {
    const { ws } = await operation("orcamento-web", { agents: [] });
    await setDailyLimit(db, ws, 70_000);
    const reserve = dailyReserve((limit) => async (purpose, estimate) =>
      (await db.rpc("reserve_ai_tokens", { p_ws: ws, p_purpose: purpose, p_estimate: estimate, p_limit: limit })).data as string | null,
    1_000_000, () => dailyCap(db, ws, today()));
    expect(await reserve("research.web", 60_000)).toBeTruthy();
    expect(await reserve("research.web", 60_000)).toBeFalsy();
  });

  it("acerto acima da reserva nunca subestima o gasto, nem deixa a próxima reserva passar de novo", async () => {
    const { ws } = await operation("orcamento-estouro", { agents: [] });
    const limit = 100_000;
    const r1 = await db.rpc("reserve_ai_tokens", { p_ws: ws, p_purpose: "research.web", p_estimate: 60_000, p_limit: limit });
    expect(r1.data).toBeTruthy();
    // A pesquisa real custou mais que a reserva (conteúdo de página pesquisada entra como entrada): o
    // acerto grava o valor real, mesmo maior que o estimado — nunca um valor menor que o gasto real.
    await db.from("ai_usage").update({ tokens: 90_000 }).eq("id", r1.data);
    // Uma segunda reserva concorrente, do mesmo tamanho, já não cabe: 90.000 + 60.000 > 100.000.
    const r2 = await db.rpc("reserve_ai_tokens", { p_ws: ws, p_purpose: "research.web", p_estimate: 60_000, p_limit: limit });
    expect(r2.data).toBeFalsy();
    // Mas ainda cabe uma reserva pequena dentro do que sobrou (10.000).
    const r3 = await db.rpc("reserve_ai_tokens", { p_ws: ws, p_purpose: "research.web", p_estimate: 10_000, p_limit: limit });
    expect(r3.data).toBeTruthy();
  });

  it("duas reservas concorrentes da mesma operação nunca somam mais que o limite (trava por advisory lock)", async () => {
    const { ws } = await operation("orcamento-concorrencia", { agents: [] });
    const limit = 100_000;
    const reserveOnce = () => db.rpc("reserve_ai_tokens", { p_ws: ws, p_purpose: "research.web", p_estimate: 60_000, p_limit: limit });
    const [a, b] = await Promise.all([reserveOnce(), reserveOnce()]);
    // 60.000 + 60.000 > 100.000: no máximo uma das duas pode ter passado, nunca as duas.
    const passed = [a.data, b.data].filter(Boolean);
    expect(passed).toHaveLength(1);
  });

  it("teto diário entra como limite da IA e o estouro é explícito", async () => {
    const { ws, user } = await operation("orcamento", { agents: ["research"] });
    await q("insert into ai_usage (workspace_id, purpose, tokens) values ($1,'x',500)", [ws]);
    await setDailyLimit(db, ws, 400);
    let error = "";
    const h: AgentHandler = { agent: "research", kind: "ai", title: "x", run: async (ctx) => {
      const r = await ctx.ai("x", "s", "d", (await import("zod")).z.object({ a: (await import("zod")).z.string() }));
      error = "error" in r ? r.error : "";
      return { summary: error };
    } };
    const ai: Deps["ai"] = (_w, o) => ({ provider: "openai", apiKey: "k", model: "m", limit: o.limit ?? 1e9, fetch,
      used: async () => 500, record: async () => {} }) as AiDeps;
    const { id } = await createTask(db, ws, { agent: "research", kind: "ai", title: "Teste", createdBy: user });
    await executeTask(db, id, { handlers: [h], ai });
    expect(error).toBe("Limite diário de IA atingido");
  });
});
