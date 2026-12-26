import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { HANDLERS } from "@/modules/agents/handlers";
import { executeTask } from "@/modules/agents/runtime";
import type { AiDeps } from "@/modules/ai/client";
import { confirmStep, installProcesses, listRuns, publishVersion, setState } from "@/modules/processes/service";
import { syncRetention } from "@/modules/retention/service";
import { computedDate, easter } from "@/modules/seasonal/dates";
import { stepDue, windowsFor } from "@/modules/seasonal/rules";
import { approvePlan, audience, cancelEventPlans, cancelPlan, createLandingDraft, createPlan, loadPlans, setStepDone, syncPlans } from "@/modules/seasonal/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

describe("datas por regra", () => {
  it("calcula as móveis e não inventa as de empresa", () => {
    expect(easter(2027)).toBe("2027-03-28");
    expect(computedDate("Carnaval", 2027)).toMatchObject({ starts_on: "2027-02-06", ends_on: "2027-02-09" });
    expect(computedDate("Dia das Mães", 2027)!.starts_on).toBe("2027-05-09");
    expect(computedDate("Dia dos Pais", 2027)!.starts_on).toBe("2027-08-08");
    expect(computedDate("Black Friday", 2027)!.starts_on).toBe("2027-11-26");
    expect(computedDate("Black Friday", 2030)!.starts_on).toBe("2030-11-29");
    expect(computedDate("SIPAT", 2027)).toBeNull();
  });
  it("antecipa as janelas quando a produção é longa", () => {
    expect(windowsFor(null)).toEqual({ planning: 120, qualification: 90, campaign: 60, followup: 30 });
    expect(windowsFor(40)).toEqual({ planning: 137, qualification: 107, campaign: 77, followup: 47 });
    expect(stepDue("demanda", "2027-12-25", windowsFor(null))).toBe("2027-08-27");
    expect(stepDue("encerrar", "2027-12-25", windowsFor(null))).toBe("2028-01-08");
  });
});

const noAi = () => ({ limit: 0, fetch, used: async () => 0, record: async () => {} }) as AiDeps;

describe("campanhas", () => {
  let pg: PGlite, db: SupabaseClient, ws: string, user: string;
  const now = new Date("2027-06-01T12:00:00Z");
  const one = async (sql: string, args: unknown[] = []) => (await pg.query<{ id: string }>(sql, args)).rows[0]?.id;
  const event = (name: string, on: string) => one(
    "insert into calendar_events (workspace_id,name,year,month,starts_on,source_name) values ($1,$2,2027,$3,$4,'teste') returning id",
    [ws, name, Number(on.slice(5, 7)), on]);
  const plan = async (eventId: string) => createPlan(db, ws, eventId, { userId: user, timezone: "America/Sao_Paulo", now });
  const actions = async (planId: string) => (await pg.query<{ status: string; company_id: string }>(
    "select status, company_id from retention_actions where dedupe_key like $1 order by dedupe_key", [`season:${planId}:%`])).rows;
  let good: string, out: string;

  beforeAll(async () => {
    pg = await freshDb();
    db = pgClient(pg);
    ({ ws, user } = await seedWorkspace(pg, "sazonal"));
    const company = async (name: string, phone: string, permission: string) => {
      const id = (await one("insert into companies (workspace_id,name) values ($1,$2) returning id", [ws, name]))!;
      await pg.query("insert into contacts (workspace_id,company_id,name,phone,source,whatsapp_permission) values ($1,$2,$3,$4,'t',$5)",
        [ws, id, `Pessoa ${name}`, phone, permission]);
      await pg.query("insert into past_orders (workspace_id,company_id,ordered_on,item,external_key) values ($1,$2,'2026-12-01','Caneca',$3)", [ws, id, name]);
      return id;
    };
    good = (await company("Boa", "+5511911110001", "unknown"));
    out = (await company("Fora", "+5511911110002", "opted_out"));
    await installProcesses(db, ws, user);
    const row = (await pg.query<{ id: string; process_id: string }>(
      "select v.id, v.process_id from process_versions v join processes p on p.id = v.process_id where p.slug = 'campanha-sazonal' and p.workspace_id = $1", [ws])).rows[0];
    await publishVersion(db, ws, row.id, user);
    await setState(db, ws, row.process_id, "active");
  });

  /** Faz o papel do worker com o runtime de verdade. */
  const work = async () => {
    for (let i = 0; i < 12; i++) {
      const queued = (await pg.query<{ id: string }>("select id from agent_tasks where status='queued' order by priority desc, created_at")).rows;
      for (const t of queued) await executeTask(db, t.id, { ai: noAi, handlers: HANDLERS });
    }
  };

  it("passo marcado aqui confirma a tarefa do processo, e tarefa feita lá marca o passo", async () => {
    const id = (await plan((await event("Dia dos Pais", "2027-08-08"))!)).id;
    await work();
    const steps = async () => (await loadPlans(db, ws)).find((p) => p.id === id)!.steps;
    const status = async (key: string) => (await pg.query<{ status: string }>(
      "select t.status from agent_tasks t join seasonal_plans p on p.id=$1 join process_runs r on r.id=p.process_run_id where t.parent_task_id=r.task_id and t.input->>'step'=$2",
      [id, key])).rows[0].status;
    await setStepDone(db, ws, (await steps()).find((s) => s.key === "demanda")!.id, user, true);
    await work();
    expect(await status("demanda")).toBe("done"); // o runtime concluiu a tarefa confirmada
    expect(await status("ofertas")).toBe("waiting_human");
    const task = (await pg.query<{ id: string }>("select id from agent_tasks where input->>'step'='ofertas' and status='waiting_human'")).rows[0].id;
    await confirmStep(db, ws, task, user); // confirmado em /processos
    await work();
    await syncPlans(db, ws);
    expect((await steps()).find((s) => s.key === "ofertas")!.done_at).not.toBeNull();
    const ofertas = (await steps()).find((s) => s.key === "ofertas")!;
    await setStepDone(db, ws, ofertas.id, user, false);
    await syncPlans(db, ws);
    expect((await steps()).find((s) => s.key === "ofertas")!.done_at).toBeNull();
    await cancelPlan(db, ws, id, "fim do teste");
    await pg.query("delete from seasonal_plans where id=$1", [id]);
    await pg.query("delete from process_runs where workspace_id=$1", [ws]);
  });

  const runs = async () => listRuns(db, ws, (await one("select id from processes where slug='campanha-sazonal' and workspace_id=$1", [ws]))!);

  it("planeja uma vez, aprova sem contatar quem saiu, replaneja no adiamento e cancela", async () => {
    const natal = (await event("Natal", "2027-12-25"))!;
    const first = await plan(natal);
    expect(first.created).toBe(true);
    expect((await plan(natal)).created).toBe(false);
    let [p] = await loadPlans(db, ws);
    expect(p.steps).toHaveLength(8);
    expect(await runs()).toHaveLength(1);

    const people = await audience(db, ws, p.id, "America/Sao_Paulo");
    expect(people.eligible.map((m) => m.companyId)).toEqual([good]);
    expect(people.excluded).toMatchObject([{ companyId: out, reason: "Descadastro ou supressão" }]);

    expect(await approvePlan(db, ws, p.id, user, "America/Sao_Paulo", now)).toBe(1);
    expect(await approvePlan(db, ws, p.id, user, "America/Sao_Paulo", now)).toBe(0);
    expect(await actions(p.id)).toEqual([{ status: "open", company_id: good }]);
    await createLandingDraft(db, ws, p.id);
    await pg.query("update landing_pages set published = true where workspace_id = $1", [ws]);

    expect(await syncPlans(db, ws)).toBe(0);
    await pg.query("update calendar_events set starts_on = '2027-12-20' where id = $1", [natal]);
    expect(await syncPlans(db, ws)).toBe(1);
    expect(await syncPlans(db, ws)).toBe(0);
    [p] = await loadPlans(db, ws);
    expect(p).toMatchObject({ status: "planned", revision: 2, target_date: "2027-12-20" });
    expect(p.steps.find((s) => s.key === "demanda")!.due_on).toBe("2027-08-07");
    expect((await actions(p.id)).map((a) => a.status)).toEqual(["dismissed"]);
    expect(await one("select id from landing_pages where published and workspace_id = $1", [ws])).toBeUndefined();
    let all = await runs();
    expect(all).toHaveLength(2);
    expect(all.filter((r) => r.open)).toHaveLength(1);

    expect(await approvePlan(db, ws, p.id, user, "America/Sao_Paulo", now)).toBe(1);
    await pg.query("update calendar_events set active = false where id = $1", [natal]);
    await syncPlans(db, ws);
    [p] = await loadPlans(db, ws);
    expect(p.status).toBe("cancelled");
    expect((await actions(p.id)).map((a) => a.status)).toEqual(["dismissed", "dismissed"]);
    all = await runs();
    expect(all.filter((r) => r.open)).toHaveLength(0);
    await expect(approvePlan(db, ws, p.id, user, "America/Sao_Paulo", now)).rejects.toThrow();
  });

  it("descadastro depois da aprovação bloqueia o alerta e a recompra não abre em paralelo", async () => {
    const id = (await plan((await event("Black Friday", "2027-11-26"))!)).id;
    expect(await approvePlan(db, ws, id, user, "America/Sao_Paulo", now)).toBe(1);
    await pg.query("insert into past_orders (workspace_id,company_id,ordered_on,item,external_key) values ($1,$2,'2025-12-01','Caneca','antiga')", [ws, good]);
    await syncRetention(db, ws, { today: "2027-12-01", timezone: "America/Sao_Paulo" });
    expect(await one("select id from retention_actions where company_id=$1 and kind='repurchase'", [good])).toBeUndefined();
    await pg.query("update contacts set whatsapp_permission='opted_out' where company_id=$1", [good]);
    await syncRetention(db, ws, { today: "2027-06-01", timezone: "America/Sao_Paulo" });
    expect((await actions(id)).map((a) => a.status)).toEqual(["blocked"]);
    await cancelPlan(db, ws, id, "fim do teste");
    await pg.query("update contacts set whatsapp_permission='unknown' where company_id=$1", [good]);
  });

  it("excluir a data cancela antes e mantém o histórico; campanhas sobrepostas não duplicam contato", async () => {
    const a = await plan((await event("Dia das Crianças", "2027-10-12"))!);
    const b = await plan((await event("Dia do Cliente", "2027-09-15"))!);
    expect(await approvePlan(db, ws, a.id, user, "America/Sao_Paulo", now)).toBe(1);
    expect(await approvePlan(db, ws, b.id, user, "America/Sao_Paulo", now)).toBe(0);
    const eventId = (await loadPlans(db, ws)).find((p) => p.id === a.id)!.calendar_event_id!;
    await cancelEventPlans(db, ws, eventId);
    await pg.query("delete from calendar_events where id = $1", [eventId]);
    const gone = (await loadPlans(db, ws)).find((p) => p.id === a.id)!;
    expect(gone).toMatchObject({ status: "cancelled", calendar_event_id: null });
    expect((await actions(a.id)).map((x) => x.status)).toEqual(["dismissed"]);
  });
});
