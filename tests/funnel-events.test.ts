import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { journeys, loadFunnelEvents, stageTimes, TRANSITIONS } from "@/modules/reports/events";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string;
const stage: Record<string, string> = {};
const id = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ws = (await seedWorkspace(pg, "funil-ev")).ws;
  for (const [i, [name, kind]] of [["Oportunidade", "open"], ["Negociação", "open"], ["Ganha", "won"], ["Perdida", "lost"]].entries()) {
    stage[name] = await id("insert into funnel_stages (workspace_id, name, position, kind) values ($1,$2,$3,$4)", [ws, name, i + 1, kind]);
  }
});

const opp = (title: string, stageName: string, extra: Record<string, unknown> = {}) => {
  const row = { workspace_id: ws, stage_id: stage[stageName], title, signal_reason: "t", created_at: "2026-10-01T12:00:00Z", ...extra };
  return id(`insert into opportunities (${Object.keys(row)}) values (${Object.keys(row).map((_, i) => `$${i + 1}`)})`, Object.values(row));
};
const activity = (o: string, body: string, at: string) =>
  pg.query("insert into activities (workspace_id, opportunity_id, kind, body, occurred_at) values ($1,$2,'stage',$3,$4)", [ws, o, body, at]);

describe("eventos canônicos do funil", () => {
  it("deriva do histórico sem inventar datas, marca teste e mede tempos", async () => {
    const won = await opp("ganha", "Ganha", { inbound_at: "2026-10-01T13:00:00Z", qualified_at: "2026-10-02T12:00:00Z", won_at: "2026-10-11T12:00:00Z" });
    const quote = await id("insert into quotes (workspace_id, opportunity_id, billed_by, created_at) values ($1,$2,'x','2026-10-03T12:00:00Z')", [ws, won]);
    await pg.query(`insert into quote_versions (workspace_id, quote_id, version, items, status, published_at, valid_until, total_cents)
      values ($1,$2,1,'[]','published','2026-10-05T12:00:00Z','2026-10-30',100)`, [ws, quote]);
    const undated = await opp("perda sem histórico", "Perdida", { loss_reason: "preço" });
    const back = await opp("reaberta", "Negociação");
    await activity(back, "Perdida", "2026-10-02T12:00:00Z");
    await activity(back, "Negociação", "2026-10-04T12:00:00Z");
    const test = await opp("teste", "Ganha", { won_at: "2026-10-02T12:00:00Z" });
    await pg.query("insert into revenue_exclusions (workspace_id, opportunity_id, reason) values ($1,$2,'test')", [ws, test]);

    const events = await loadFunnelEvents(db, ws, { from: "2026-01-01", to: "2026-12-31", timezone: "America/Sao_Paulo" });
    const of = (o: string) => Object.fromEntries(events.filter((e) => e.opportunityId === o).map((e) => [e.stage, e.at]));
    expect(of(won)).toMatchObject({ contact: "2026-10-01T13:00:00.000Z", reply: "2026-10-01T13:00:00.000Z",
      quote: "2026-10-03T12:00:00.000Z", proposal: "2026-10-05T12:00:00.000Z", order: "2026-10-11T12:00:00.000Z" });
    expect(of(undated)).toMatchObject({ lost: null });
    expect(of(back)).toMatchObject({ negotiation: "2026-10-04T12:00:00.000Z", reopened: "2026-10-04T12:00:00.000Z", lost: "2026-10-02T12:00:00.000Z" });
    expect(events.find((e) => e.opportunityId === back && e.stage === "lost")?.superseded).toBe(true);
    // Quem chegou chamando fica fora de "contato → resposta".
    const reply = TRANSITIONS.find((t) => t.stage === "Contato → resposta")!;
    expect(reply.eligible(of(won))).toBe(false);
    const asked = { outbound: "2026-10-01T00:00:00Z" };
    expect([reply.eligible(asked), reply.passed(asked), reply.passed({ ...asked, reply: "2026-10-02T00:00:00Z" })]).toEqual([true, false, true]);
    expect(events.filter((e) => e.opportunityId === test).every((e) => e.excluded === "test")).toBe(true);
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
    expect(journeys(events)).toHaveLength(3);
    expect(stageTimes(events, 30)).toMatchObject([{ medianDays: 4, n: 1, insufficient: true }, { medianDays: 10, n: 1 }]);
  });
});
