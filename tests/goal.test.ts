import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { findBottlenecks, reverseSimulate } from "@/modules/learning/stats";
import { businessDaysOf, goalStatus } from "@/modules/reports/goal";
import { loadReport } from "@/modules/reports/data";
import { buildReport } from "@/modules/learning/report";
import { periodResult, saleFrom } from "@/modules/reports/metrics";
import { DEFAULT_CALENDAR } from "@/modules/scoring/sla";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const tz = "America/Sao_Paulo";

describe("simulador reverso", () => {
  const base = { gapCents: 10_000_000, ticketCents: 500_000, proposalToOrderBps: 2000, leadToProposalBps: 3000, businessDays: 22 };
  it("exemplo da especificação, arredondando para cima em cada etapa", () => {
    expect(reverseSimulate(base)).toEqual({ orders: 20, proposals: 100, leads: 334, leadsPerDay: 16, proposalsPerDay: 5 });
  });
  it("meta já batida não pede nada; sem dia útil não há valor por dia", () => {
    expect(reverseSimulate({ ...base, gapCents: 0 })).toMatchObject({ orders: 0, leads: 0, leadsPerDay: 0 });
    expect(reverseSimulate({ ...base, businessDays: 0 })).toMatchObject({ leads: 334, leadsPerDay: null, proposalsPerDay: null });
  });
  it("recusa zero, ausente, negativo, fracionado e acima de 100%", () => {
    expect(reverseSimulate({ ...base, gapCents: 0, ticketCents: null, proposalToOrderBps: null, leadToProposalBps: null }))
      .toMatchObject({ orders: 0, leads: 0 });
    for (const bad of [{ ticketCents: 0 }, { ticketCents: null }, { proposalToOrderBps: 0 }, { leadToProposalBps: 10_001 },
      { gapCents: -1 }, { ticketCents: 1.5 }, { proposalToOrderBps: Number.NaN }, { businessDays: -1 }])
      expect(reverseSimulate({ ...base, ...bad }), JSON.stringify(bad)).toHaveProperty("error");
  });
});

describe("gargalo só com evidência", () => {
  const stage = (recentHit: number, recentN: number, baseHit: number, baseN: number) =>
    findBottlenecks([{ stage: "Proposta → pedido", recent: [recentHit, recentN], baseline: [baseHit, baseN] }]);
  it("intervalos separados e amostra nas duas janelas", () => {
    expect(stage(2, 40, 50, 100)).toHaveLength(1);
    expect(stage(18, 40, 50, 100)).toEqual([]);
    expect(stage(0, 29, 50, 100)).toEqual([]);
    expect(stage(2, 40, 15, 29)).toEqual([]);
  });
});

describe("dias úteis", () => {
  it("usa fins de semana, feriados nacionais e os da operação", () => {
    expect(businessDaysOf("2026-11", DEFAULT_CALENDAR)).toHaveLength(19); // 02/11 e 20/11 são feriados
    expect(businessDaysOf("2026-11", { ...DEFAULT_CALENDAR, holidays: ["2026-11-03"] })).toHaveLength(18);
  });
});

let pg: PGlite, db: SupabaseClient, ws: string, other: string, user: string;
const stageId: Record<string, string> = {};

type Quote = { total: number; entries?: [string, number][]; versions?: number };
async function order(name: string, wonAt: string | null, quotes: Quote[] = [], extra: { stage?: string; loss?: string; workspace?: string } = {}) {
  const w = extra.workspace ?? ws;
  const opp = (await pg.query<{ id: string }>(
    `insert into opportunities (workspace_id, stage_id, title, signal_reason, created_at, won_at, loss_reason)
     values ($1,$2,$3,'t','2026-10-01T12:00:00Z',$4,$5) returning id`,
    [w, stageId[`${w}:${extra.stage ?? "Ganha"}`], name, wonAt, extra.loss ?? null])).rows[0].id;
  for (const q of quotes) {
    const quote = (await pg.query<{ id: string }>("insert into quotes (workspace_id, opportunity_id, billed_by) values ($1,$2,'x') returning id", [w, opp])).rows[0].id;
    for (let v = 1; v <= (q.versions ?? 1); v++) {
      // A última versão carrega o total; as anteriores, o dobro, para acusar soma indevida.
      await pg.query(`insert into quote_versions (workspace_id, quote_id, version, status, total_cents, valid_until, published_at)
        values ($1,$2,$3,'approved',$4,'2099-01-01','2026-10-05T12:00:00Z')`, [w, quote, v, v === (q.versions ?? 1) ? q.total : q.total * 2]);
    }
    for (const [kind, amount] of q.entries ?? [])
      await pg.query("insert into finance_entries (workspace_id, quote_id, kind, amount_cents) values ($1,$2,$3,$4)", [w, quote, kind, amount]);
  }
  return opp;
}

const NOW = new Date("2026-11-16T15:00:00Z");

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  const a = await seedWorkspace(pg, "meta-a");
  const b = await seedWorkspace(pg, "meta-b");
  ws = a.ws; other = b.ws; user = a.user;
  for (const w of [ws, other]) {
    for (const [position, [name, kind]] of [["Oportunidade", "open"], ["Ganha", "won"], ["Perdida", "lost"], ["Recompra", "repurchase"]].entries()) {
      stageId[`${w}:${name}`] = (await pg.query<{ id: string }>(
        "insert into funnel_stages (workspace_id, name, position, kind) values ($1,$2,$3,$4) returning id", [w, name, position, kind])).rows[0].id;
    }
  }
  await order("borda: outubro", "2026-11-01T02:59:00Z", [{ total: 111_00 }]);
  await order("borda: novembro", "2026-11-01T03:00:00Z", [{ total: 1_000_00 }]);
  await order("duas versões", "2026-11-05T12:00:00Z", [{ total: 2_000_00, versions: 2 }]);
  await order("dois orçamentos", "2026-11-06T12:00:00Z", [{ total: 3_000_00 }, { total: 500_00 }]);
  await order("parcial", "2026-11-07T12:00:00Z", [{ total: 4_000_00, entries: [["cancellation", 1_000_00], ["discount", 100_00]] }]);
  await order("cancelado", "2026-11-08T12:00:00Z", [{ total: 5_000_00, entries: [["cancellation", 5_000_00]] }]);
  await order("virou perdida", "2026-11-09T12:00:00Z", [{ total: 6_000_00 }], { stage: "Perdida", loss: "preço" });
  await order("reaberta", "2026-11-09T12:00:00Z", [{ total: 7_000_00 }], { stage: "Oportunidade" });
  await order("recompra", "2026-11-10T12:00:00Z", [{ total: 800_00 }], { stage: "Recompra" });
  await order("sem valor", "2026-11-10T12:00:00Z");
  for (const [name, reason] of [["pedido de teste", "test"], ["duplicado", "duplicate"], ["simulado", "simulation"]]) {
    const id = await order(name, "2026-11-11T12:00:00Z", [{ total: 9_000_00 }]);
    await pg.query("insert into revenue_exclusions (workspace_id, opportunity_id, reason) values ($1,$2,$3)", [ws, id, reason]);
  }
  await order("outra operação", "2026-11-11T12:00:00Z", [{ total: 99_000_00 }], { workspace: other });
}, 60_000);

/** Consulta escrita à parte, sem reaproveitar o código da aplicação. */
const independent = async () => (await pg.query<{ orders: number; cents: number }>(`
  with q as (
    select quotes.opportunity_id as opp,
      (select v.total_cents from quote_versions v where v.quote_id = quotes.id and v.status = 'approved' order by v.version desc limit 1) as total,
      coalesce((select sum(f.amount_cents) from finance_entries f where f.quote_id = quotes.id and f.kind in ('cancellation','discount')), 0) as off,
      exists (select 1 from finance_entries f where f.quote_id = quotes.id and f.kind = 'cancellation') as cancelled
    from quotes),
  o as (
    select opp, sum(greatest(total - off, 0)) as net, bool_or(cancelled) as cancelled from q group by opp)
  select count(*)::int as orders, coalesce(sum(o.net), 0)::int as cents
  from opportunities p join funnel_stages s on s.id = p.stage_id left join o on o.opp = p.id
  where p.workspace_id = $1 and s.kind in ('won','repurchase') and p.loss_reason is null
    and to_char(p.won_at at time zone 'America/Sao_Paulo', 'YYYY-MM') = '2026-11'
    and not exists (select 1 from revenue_exclusions x where x.opportunity_id = p.id)
    and not (coalesce(o.cancelled, false) and coalesce(o.net, 0) = 0)`, [ws])).rows[0];

describe("meta do mês sobre o banco das migrações", () => {
  it("pedidos fechados válidos batem com a consulta independente", async () => {
    const s = await goalStatus(db, ws, NOW);
    const sql = await independent();
    expect({ orders: s.orders, cents: s.closedCents }).toEqual(sql);
    expect(sql).toEqual({ orders: 6, cents: 1_000_00 + 2_000_00 + 3_500_00 + 2_900_00 + 800_00 });
    expect(s).toMatchObject({ month: "2026-11", timezone: tz, targetCents: 10_000_000, targetSource: "default",
      gapCents: 10_000_000 - sql.cents, ordersWithoutValue: 1, cancelledOrders: 1, excludedOrders: 3, exclusionsAvailable: true });
    expect(s.businessDays).toEqual({ total: 19, elapsed: 9, remaining: 10 });
  });
  it("o painel de relatórios chega ao mesmo número", async () => {
    const r = await loadReport(db, ws, "owner", { from: "2026-11-01", to: "2026-11-30" }, tz);
    expect({ orders: r.result.orders, cents: r.result.closedCents }).toEqual(await independent());
  });
  it("o relatório do diretor chega ao mesmo número", async () => {
    const r = await buildReport(db, ws, { from: "2026-11-01", to: "2026-11-30", timezone: tz });
    const value = (label: string) => r.facts.find((f) => f.label.startsWith(label))?.value;
    expect({ orders: value("Ganhas"), cents: value("Valor das ganhas") }).toEqual(await independent());
  });
  it("cancelado não é pedido, mas o custo realizado continua na margem", () => {
    const opp = { id: "a", title: "a", created_at: "2026-11-01T12:00:00Z", qualified_at: null, won_at: "2026-11-02T12:00:00Z", attributed_origin: null };
    const sales = new Map([["a", saleFrom("a", 1000, null, [{ kind: "cancellation", amount_cents: 1000 }, { kind: "realized_cost", amount_cents: 300 }])]]);
    expect(periodResult([opp], sales, { from: "2026-11-01", to: "2026-11-30" }, tz))
      .toMatchObject({ orders: 0, closedCents: 0, marginCents: -300 });
  });
  it("com amostra: taxas do histórico, três cenários e gargalo; reaberta segue no pipeline", async () => {
    const w = (await seedWorkspace(pg, "meta-h")).ws;
    for (const [position, [name, kind]] of [["Oportunidade", "open"], ["Ganha", "won"], ["Perdida", "lost"]].entries())
      stageId[`${w}:${name}`] = (await pg.query<{ id: string }>(
        "insert into funnel_stages (workspace_id, name, position, kind) values ($1,$2,$3,$4) returning id", [w, name, position, kind])).rows[0].id;
    const cohort = async (createdAt: string, total: number, won: number) => {
      for (let i = 0; i < total; i++) {
        const id = await order(`h${i}`, i < won ? "2026-10-20T12:00:00Z" : null, [{ total: 1_000_00 }],
          { workspace: w, stage: i < won ? "Ganha" : "Perdida", loss: i < won ? undefined : "preço" });
        await pg.query("update opportunities set created_at = $2 where id = $1", [id, createdAt]);
      }
    };
    await cohort("2026-04-01T12:00:00Z", 60, 30);
    await cohort("2026-09-10T12:00:00Z", 35, 2);
    const reopened = await order("reaberta com proposta", "2026-10-01T12:00:00Z", [{ total: 500_00 }], { workspace: w, stage: "Oportunidade" });
    await pg.query(`update quote_versions set status = 'published' where quote_id in (select id from quotes where opportunity_id = $1)`, [reopened]);
    await pg.query("update quote_versions set published_at = '2026-09-15T12:00:00Z' where workspace_id = $1", [w]);
    const s = await goalStatus(db, w, NOW);
    expect(s.rates.ticket).toEqual({ value: 1_000_00, source: "history", n: 32 });
    expect(s.rates.proposalToOrder).toMatchObject({ source: "history", n: 95 });
    expect(s.openProposals).toEqual({ count: 1, cents: 500_00 });
    const [low, mid, high] = s.scenarios.map((x) => x.forecastCents);
    expect(low).toBeLessThan(mid);
    expect(mid).toBeLessThan(high);
    expect(s.bottlenecks.map((b) => b.stage)).toEqual(["Proposta → pedido"]);
  }, 60_000);
  it("virada do mês no fuso da operação", async () => {
    expect((await goalStatus(db, ws, new Date("2026-11-01T02:59:00Z")))).toMatchObject({ month: "2026-10", closedCents: 111_00 });
    expect((await goalStatus(db, ws, new Date("2026-11-30T23:00:00Z"))).businessDays.remaining).toBe(1);
  });
  it("sem amostra não há previsão, plano nem gargalo", async () => {
    const s = await goalStatus(db, ws, NOW);
    expect(s.scenarios).toEqual([]);
    expect(s.plan).toHaveProperty("error");
    expect(s.bottlenecks).toEqual([]);
    expect(s.rates.proposalToOrder.source).toBe("missing");
  });
  it("meta e hipóteses salvas valem para o mês e a meta é herdada depois", async () => {
    await pg.query(`insert into revenue_goals (workspace_id, month, target_cents, ticket_cents, proposal_to_order_bps, lead_to_proposal_bps)
      values ($1,'2026-11-01',2000000,500000,2000,3000)`, [ws]);
    const s = await goalStatus(db, ws, NOW);
    expect(s).toMatchObject({ targetCents: 2_000_000, targetSource: "configured", gapCents: 2_000_000 - 10_200_00 });
    expect(s.plan).toMatchObject({ orders: 2, proposals: 10, leads: 34, leadsPerDay: 4 });
    expect(s.rates.ticket).toMatchObject({ source: "hypothesis", value: 500000 });
    expect(s.scenarios.map((x) => x.key)).toEqual(["conservative", "base", "optimistic"]);
    const next = await goalStatus(db, ws, new Date("2026-12-10T15:00:00Z"));
    expect(next).toMatchObject({ targetCents: 2_000_000, targetSource: "inherited", closedCents: 0 });
    expect(next.rates.ticket.source).toBe("missing");
  });
  it("funciona sem a migração 0030 aplicada", async () => {
    const bare = await freshDb();
    await bare.exec("drop table revenue_exclusions; drop table revenue_goals");
    const c = await seedWorkspace(bare, "meta-c");
    const s = await goalStatus(pgClient(bare), c.ws, NOW);
    expect(s).toMatchObject({ targetCents: 10_000_000, targetSource: "default", exclusionsAvailable: false, closedCents: 0 });
  }, 60_000);
  it("quem não é da operação não grava meta", async () => {
    await pg.exec(`set request.jwt.claim.sub = '${user}'; set role authenticated;`);
    try {
      await expect(pg.query("insert into revenue_goals (workspace_id, month, target_cents) values ($1,'2027-01-01',1)", [other])).rejects.toThrow();
    } finally { await pg.exec("reset role; set request.jwt.claim.sub = '';"); }
  });
});
