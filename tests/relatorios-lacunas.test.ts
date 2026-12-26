import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { loadFacts } from "@/modules/learning/data";
import { group } from "@/modules/learning/stats";
import { performance } from "@/modules/quality/performance";
import { areaBottlenecks } from "@/modules/reports/bottlenecks";
import { journeys, loadFunnelEvents } from "@/modules/reports/events";
import { loadMoney } from "@/modules/reports/money";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const TZ = "America/Sao_Paulo", now = new Date("2026-11-20T15:00:00Z");
let pg: PGlite, db: SupabaseClient, ws: string;
const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ws = (await seedWorkspace(pg, "lacunas-rel")).ws;
  const open = await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Aberta',1,'open')", [ws]);
  const won = await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Ganha',2,'won')", [ws]);
  const opp = (stage: string, extra: Record<string, unknown> = {}) => {
    const row = { workspace_id: ws, stage_id: stage, title: "o", signal_reason: "t", created_at: "2026-11-02T12:00:00Z", qualified_at: "2026-11-03T12:00:00Z", ...extra };
    return one(`insert into opportunities (${Object.keys(row)}) values (${Object.keys(row).map((_, i) => `$${i + 1}`)})`, Object.values(row));
  };
  const sold = await opp(won, { won_at: "2026-11-10T12:00:00Z" });
  await opp(open); // qualificada há semanas, sem proposta: cotação atrasada
  await opp(open, { qualified_at: "2026-11-20T12:00:00Z" }); // ainda no prazo: fora da conta
  const test = await opp(won, { won_at: "2026-11-10T12:00:00Z" });
  await pg.query("insert into revenue_exclusions (workspace_id,opportunity_id,reason) values ($1,$2,'test')", [ws, test]);
  for (const [o, cents] of [[sold, 50000], [test, 99999]] as const) {
    const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'b')", [ws, o]);
    await pg.query(`insert into quote_versions (workspace_id,quote_id,version,items,status,published_at,valid_until,total_cents)
      values ($1,$2,1,'[]','approved','2026-11-04T12:00:00Z','2099-01-01',$3)`, [ws, quote, cents]);
    for (const kind of ["invoiced", "received"]) {
      await pg.query("insert into finance_entries (workspace_id,quote_id,kind,amount_cents,occurred_on) values ($1,$2,$3,$4,'2026-11-12')", [ws, quote, kind, cents]);
    }
  }
  await pg.query(`insert into lead_qualifications (workspace_id,opportunity_id,data,updated_at) values ($1,$2,$3,'2026-11-05')`,
    [ws, sold, JSON.stringify({ skill: { slug: "qualificar-inbound", number: 2 } })]);
  await pg.query("insert into ai_usage (workspace_id,purpose,tokens,cost_micros,created_at) values ($1,'t',10,500,'2026-11-10'),($1,'t',5,null,'2026-11-10')", [ws]);
  await pg.query("insert into ad_metrics (workspace_id,channel,campaign_external_id,creative_key,day,currency,cost_cents,impressions,clicks,source) values ($1,'instagram','1','','2026-11-12','BRL',1,1,0,'demo')", [ws]);
  const task = await one("insert into agent_tasks (workspace_id,agent,kind,title) values ($1,'research','k','tarefa')", [ws]);
  const run = await one(`insert into agent_runs (workspace_id,task_id,agent,config_version,status,cost_micros,started_at,finished_at)
    values ($1,$2,'research',1,'ok',200,'2026-11-10T12:00:00Z','2026-11-10T12:00:10Z')`, [ws, task]);
  await pg.query("insert into tool_calls (workspace_id,run_id,tool,ok,detail,created_at) values ($1,$2,'a',false,'Ferramenta desativada pelo operador','2026-11-10'),($1,$2,'b',false,'timeout','2026-11-10')", [ws, run]);
});

describe("funil, dinheiro e gargalo de cotação", () => {
  it("eventos com moeda, custo e evidência; faturado e recebido do financeiro", async () => {
    const events = await loadFunnelEvents(db, ws, { from: "2026-11-01", to: "2026-11-30", timezone: TZ });
    const invoiced = events.find((e) => e.stage === "invoiced" && !e.excluded)!;
    expect(invoiced).toMatchObject({ valueCents: 50000, currency: "BRL", at: "2026-11-12" });
    expect(invoiced.evidence).toMatch(/^finance_entries:/);
    expect(events.find((e) => e.stage === "order" && !e.excluded)).toMatchObject({ currency: "BRL", costCents: null });
    expect(events.every((e) => e.evidence.includes(":"))).toBe(true);
    expect(journeys(events).filter((j) => j.received)).toHaveLength(1);
  });

  it("totais do mês sem pedido de teste; IA só para o proprietário", async () => {
    const owner = await loadMoney(db, ws, "owner", TZ, now);
    expect(owner.finance).toEqual({ invoicedCents: 50000, receivedCents: 50000 });
    expect(owner.ai).toEqual({ costMicros: 500, calls: 2, unpriced: 1, tokens: 15, videoMicros: 0 });
    expect(owner.freshness.find((f) => f.label === "Métricas de anúncios")).toMatchObject({ status: "sem dados", asOf: null });
    expect((await loadMoney(db, ws, "commercial_manager", TZ, now)).ai).toBeNull();
  });

  it("demora de cotação conta quem passou do prazo e ignora quem ainda está nele", async () => {
    const area = (await areaBottlenecks(db, ws, "owner", TZ, now)).find((a) => a.area === "quote_time")!;
    // Vendida cotou em 1 dia útil; a parada está atrasada; a de hoje fica fora.
    expect(area).toMatchObject({ n: 2, state: "small_sample" });
    expect(area.note).toContain("1 de 2");
  });
});

describe("Skill e agente", () => {
  it("conversão por Skill só com o que foi registrado", async () => {
    const facts = await loadFacts(db, ws, { from: "2026-11-01", to: "2026-11-30", timezone: TZ });
    expect(group(facts, (f) => f.skill).rows).toMatchObject([{ key: "qualificar-inbound v2", n: 1, won: 1, insufficient: true }]);
  });

  it("separa recusa de política de falha técnica e não inventa taxa", async () => {
    const got = await performance(db, ws, now);
    expect(got.agents).toMatchObject([{ key: "research", runs: 1, calls: 2, blocked: 1, blockRate: null, costMicros: 200, medianSeconds: 10 }]);
    expect(got.skills).toEqual([]);
  });
});
