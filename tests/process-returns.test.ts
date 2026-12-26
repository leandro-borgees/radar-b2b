/** R38-18: retorno operacional consolidado e volume/custo no catálogo. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { PROCESS_CATALOG } from "@/modules/processes/catalog";
import { baselineKinds, operationalReturn } from "@/modules/processes/returns";
import { installProcesses, listProcesses, saveBaseline } from "@/modules/processes/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string, user: string;
beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "ret"));
  await installProcesses(db, ws, user);
}, 60_000);

describe("retorno operacional", () => {
  it("o catálogo diz de onde sai volume e custo", () => {
    for (const p of PROCESS_CATALOG) expect(p.spec.volume && p.spec.cost).toBeTruthy();
  });

  it("separa referência medida de estimada e não inventa número", async () => {
    const [a] = await listProcesses(db, ws);
    const run = (await pg.query<{ id: string }>("insert into agent_tasks (workspace_id,agent,kind,title,status) values ($1,'director','process.start','Início','done') returning id", [ws])).rows[0].id;
    await pg.query("insert into agent_tasks (workspace_id,agent,kind,title,status,parent_task_id) values ($1,'director','director.plan','Plano do dia','done',$2)", [ws, run]);
    await pg.query("insert into process_runs (workspace_id,process_id,version_id,task_id,trigger,slot) values ($1,$2,$3,$4,'manual','s1')", [ws, a.id, a.latest.id, run]);
    const empty = await operationalReturn(db, ws, await listProcesses(db, ws));
    expect(empty).toMatchObject({ runs: 1, done: 1, saved: { measured: null, estimated: null }, withoutBaseline: 1, failureRate: 0, interventionRate: 0 });
    await saveBaseline(db, ws, a.id, { manualMinutes: 30, interventionMinutes: 5, hourlyCostCents: 6000, source: "cronômetro", userId: user, kind: "measured" });
    expect((await baselineKinds(db, ws)).get(a.id)).toBe("measured");
    const r = await operationalReturn(db, ws, await listProcesses(db, ws));
    expect(r.saved).toEqual({ measured: 30, estimated: null });
    expect(r.avoidedCents.measured).toBe(3000);
  });

  it("sem a 0062, salva a referência e trata como estimada", async () => {
    await pg.exec("alter table processes drop column baseline_kind");
    const [a] = await listProcesses(db, ws);
    await saveBaseline(db, ws, a.id, { manualMinutes: 10, interventionMinutes: 0, hourlyCostCents: null, source: "conversa", userId: user, kind: "measured" });
    expect((await operationalReturn(db, ws, await listProcesses(db, ws))).saved.estimated).toBe(10);
  });
});
