import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { areaBottlenecks } from "@/modules/reports/bottlenecks";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const now = new Date("2027-06-01T12:00:00Z"), TZ = "America/Sao_Paulo";
let pg: PGlite, db: ReturnType<typeof pgClient>;
beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); }, 60_000);
const id = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;

describe("gargalos por área", () => {
  it("sem registro diz não informado; com pouco, amostra insuficiente; com amostra, aponta", async () => {
    const { ws } = await seedWorkspace(pg, "gargalos");
    const run = async () => Object.fromEntries((await areaBottlenecks(db, ws, "owner", TZ, now)).map((a) => [a.area, a]));
    expect(Object.values(await run()).map((a) => a.state)).toEqual(Array(5).fill("not_informed"));

    const stage = await id("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Teste',90,'open')", [ws]);
    const lost = (i: number, reason: string) => id(
      "insert into opportunities (workspace_id,stage_id,title,signal_reason,loss_reason,created_at) values ($1,$2,$3,'r',$4,'2027-05-01')",
      [ws, stage, `o${i}`, reason]);
    const first = await lost(0, "Preço");
    await pg.query("insert into tasks (workspace_id,opportunity_id,title,due_at) values ($1,$2,'t','2027-05-10')", [ws, first]);
    let got = await run();
    expect(got.price).toMatchObject({ state: "small_sample", n: 1 });
    expect(got.followup).toMatchObject({ state: "small_sample", n: 1 });

    for (let i = 1; i < 40; i++) {
      const opp = await lost(i, i < 30 ? "Preço" : "Prazo não atende");
      await pg.query("insert into tasks (workspace_id,opportunity_id,title,due_at,done_at) values ($1,$2,'t','2027-05-10','2027-05-10')", [ws, opp]);
    }
    const page = await id("insert into landing_pages (workspace_id,title,slug) values ($1,'P','p')", [ws]);
    for (let i = 0; i < 120; i++) {
      await pg.query("insert into landing_events (workspace_id,page_id,variant,visitor,kind,created_at) values ($1,$2,'a',$3,'view','2027-05-20')",
        [ws, page, `v${i}`]);
    }
    await pg.query("insert into ad_metrics (workspace_id,day,channel,source,campaign_external_id,currency,cost_cents,impressions,clicks) values ($1,'2027-05-20','instagram','api','c1','BRL',100,5000,1)", [ws]);
    got = await run();
    expect(got.price).toMatchObject({ state: "bottleneck", n: 40 });
    expect(got.followup).toMatchObject({ state: "no_signal", n: 40 });
    expect(got.landing).toMatchObject({ state: "bottleneck", n: 120 });
    expect(got.margin.state).toBe("not_informed");
    expect(got.traffic).toMatchObject({ state: "bottleneck", n: 5000 });
  });

  it("margem usa só custo completo e o piso registrado", async () => {
    const { ws } = await seedWorkspace(pg, "gargalos-margem");
    const stage = await id("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Teste',90,'open')", [ws]);
    for (let i = 0; i < 32; i++) {
      const opp = await id("insert into opportunities (workspace_id,stage_id,title,signal_reason) values ($1,$2,$3,'r')", [ws, stage, `m${i}`]);
      const quote = await id("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'us')", [ws, opp]);
      const version = await id("insert into quote_versions (workspace_id,quote_id,version,status,published_at,valid_until,items) values ($1,$2,1,'draft',null,'2027-07-01','[]')", [ws, quote]);
      await pg.query("insert into quote_version_costs (quote_version_id,workspace_id,margin_bps,floor_bps,pending_costs) values ($1,$2,1000,3000,$3)",
        [version, ws, i < 31 ? "{}" : "{supply_cents}"]);
      await pg.query("update quote_versions set supply_confirmed=true, status='published' where id=$1", [version]);
      await pg.query("update quote_versions set published_at='2027-05-15' where id=$1", [version]);
    }
    const margin = (await areaBottlenecks(db, ws, "owner", TZ, now)).find((a) => a.area === "margin")!;
    expect(margin).toMatchObject({ state: "bottleneck", n: 31 });
  });
});
