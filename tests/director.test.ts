/** Diretor proativo: briefing determinístico, agenda, decisões, revisão semanal e alertas, no banco das migrações. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import type { AiDeps } from "@/modules/ai/client";
import { executeTask, type Deps } from "@/modules/agents/runtime";
import { collect } from "@/modules/alerts/collect";
import { agents } from "@/modules/director/agent";
import { generateBriefing, loadBriefing } from "@/modules/director/briefing";
import { dueDay, parseBriefing } from "@/modules/director/config";
import { decideItem, outcomes } from "@/modules/director/decisions";
import { scheduleDirector } from "@/modules/director/jobs";
import { weeklyReview } from "@/modules/director/review";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { installCatalog } from "@/modules/skills/service";
import { pgClient } from "./pg-client";

const tz = "America/Sao_Paulo";
let pg: PGlite, db: SupabaseClient;
const q = async <T>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const noAi: Deps["ai"] = () => ({ limit: 0, fetch, used: async () => 0, record: async () => {} }) as AiDeps;
const deps: Deps = { handlers: agents, ai: noAi };
// 2026-11-16 é segunda-feira; 11h00 UTC = 08h00 em São Paulo.
const at = (day: string, utc = "11:00") => new Date(`${day}T${utc}:00Z`);

async function operation(slug: string) {
  const { ws, user } = await seedWorkspace(pg, slug);
  const stage: Record<string, string> = {};
  for (const [i, [name, kind]] of [["Oportunidade", "open"], ["Ganha", "won"]].entries())
    stage[kind] = (await q<{ id: string }>("insert into funnel_stages (workspace_id,name,position,kind) values ($1,$2,$3,$4) returning id", [ws, name, i, kind]))[0].id;
  await q("insert into agent_configs (workspace_id,agent,enabled,autonomy) values ($1,'director',true,'suggest')", [ws]);
  const opp = async (title: string, extra: Record<string, unknown> = {}, total?: number, status = "approved") => {
    const row = { workspace_id: ws, stage_id: stage.open, title, signal_reason: "t", created_at: "2026-11-02T12:00:00Z", ...extra };
    const cols = Object.keys(row);
    const id = (await q<{ id: string }>(`insert into opportunities (${cols}) values (${cols.map((_, i) => `$${i + 1}`)}) returning id`, Object.values(row)))[0].id;
    if (total) {
      const quote = (await q<{ id: string }>("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'x') returning id", [ws, id]))[0].id;
      await q(`insert into quote_versions (workspace_id,quote_id,version,status,total_cents,valid_until,published_at)
        values ($1,$2,1,$3,$4,'2099-01-01','2026-11-03T12:00:00Z')`, [ws, quote, status, total]);
    }
    return id;
  };
  return { ws, user, stage, opp };
}
const items = (ws: string, day: string) => q<{ id: string; key: string; status: string; score: number; reasons: { points: number; reason: string }[]; href: string; opportunity_id: string | null }>(
  "select id,key,status,score,reasons,href,opportunity_id from director_items where workspace_id=$1 and day=$2 order by score desc, key", [ws, day]);

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
}, 60_000);

describe("agenda", () => {
  it("horário, fim de semana, feriado, dias e fuso", () => {
    const cfg = parseBriefing({}, tz);
    expect(cfg).toMatchObject({ enabled: true, time: "08:00", timezone: tz, days: [1, 2, 3, 4, 5] });
    expect(dueDay(cfg, at("2026-11-16", "10:59"))).toBeNull();
    expect(dueDay(cfg, at("2026-11-16"))).toBe("2026-11-16");
    expect(dueDay(cfg, at("2026-11-15"))).toBeNull(); // domingo
    expect(dueDay(cfg, at("2026-11-20"))).toBeNull(); // feriado
    expect(dueDay(parseBriefing({ briefing: { days: [0] } }, tz), at("2026-11-22"))).toBe("2026-11-22");
    expect(dueDay(parseBriefing({ briefing: { timezone: "America/Manaus" } }, tz), at("2026-11-16"))).toBeNull();
    expect(dueDay(parseBriefing({ briefing: { enabled: false } }, tz), at("2026-11-16"))).toBeNull();
    expect(parseBriefing({ briefing: { time: "99:99", timezone: "Lua/Base" } }, tz)).toMatchObject({ time: "08:00", timezone: tz });
  });

  it("um ciclo por dia, retomada após falha, pausa e agente desligado", async () => {
    const { ws } = await operation("agenda");
    const tasks = () => q<{ id: string; status: string; dedupe_key: string }>(
      "select id,status,dedupe_key from agent_tasks where workspace_id=$1 and kind='director.briefing' order by created_at", [ws]);
    await scheduleDirector(db, at("2026-11-16", "10:00"));
    expect(await tasks()).toHaveLength(0);
    await scheduleDirector(db, at("2026-11-17"));
    await scheduleDirector(db, at("2026-11-17", "11:01"));
    expect(await tasks()).toHaveLength(1);
    await q("update agent_tasks set status='failed', finished_at=$2 where id=$1", [(await tasks())[0].id, at("2026-11-17").toISOString()]);
    await scheduleDirector(db, at("2026-11-17", "11:05"));
    expect(await tasks()).toHaveLength(1); // espera antes de tentar de novo
    await scheduleDirector(db, at("2026-11-17", "11:30"));
    expect(await tasks()).toHaveLength(2);
    await q("insert into radar_settings (workspace_id,automations_paused) values ($1,true)", [ws]);
    await scheduleDirector(db, at("2026-11-18"));
    await q("update radar_settings set automations_paused=false where workspace_id=$1", [ws]);
    await q("update agent_configs set enabled=false where workspace_id=$1", [ws]);
    await scheduleDirector(db, at("2026-11-18"));
    expect(await tasks()).toHaveLength(2);
  });
});

describe("briefing", () => {
  let o: Awaited<ReturnType<typeof operation>>, lead: string, late: string;
  const NOW = at("2026-11-16", "15:00");
  beforeAll(async () => {
    o = await operation("brief");
    const other = await operation("vizinha");
    const won = (day: string) => ({ stage_id: o.stage.won, won_at: `2026-11-${day}T12:00:00Z` });
    await o.opp("pedido 1", won("05"), 2_000_00);
    await o.opp("cancelado", won("06"), 9_000_00);
    await q(`insert into finance_entries (workspace_id,quote_id,kind,amount_cents)
      select workspace_id,quote_id,'cancellation',total_cents from quote_versions where total_cents=900000`);
    const test = await o.opp("teste", won("07"), 5_000_00);
    await q("insert into revenue_exclusions (workspace_id,opportunity_id,reason) values ($1,$2,'test')", [o.ws, test]);
    await other.opp("alheio", { stage_id: other.stage.won, won_at: "2026-11-05T12:00:00Z" }, 77_000_00);
    lead = await o.opp("lead sem resposta", { inbound_at: "2026-11-13T12:00:00Z" });
    late = await o.opp("retorno atrasado", { next_action: "Ligar", next_action_at: "2026-11-10T12:00:00Z" }, 4_000_00, "published");
    await o.opp("parada sem motivo", { next_action: "Depois", next_action_at: "2027-03-01T12:00:00Z" });
  });

  it("KPIs iguais à consulta independente, plano explicável e sem probabilidade", async () => {
    await generateBriefing(db, o.ws, NOW);
    const b = (await loadBriefing(db, o.ws))!;
    const sql = (await q<{ n: number; cents: number }>(`
      select count(*)::int n, sum(v.total_cents)::int cents from opportunities p
      join quotes k on k.opportunity_id=p.id join quote_versions v on v.quote_id=k.id and v.status='approved'
      where p.workspace_id=$1 and p.won_at >= '2026-11-01T03:00:00Z' and p.won_at < '2026-12-01T03:00:00Z'
        and not exists (select 1 from revenue_exclusions x where x.opportunity_id=p.id)
        and v.total_cents > coalesce((select sum(amount_cents) from finance_entries f where f.quote_id=k.id),0)`, [o.ws]))[0];
    expect(b.content.goal).toMatchObject({ orders: sql.n, closedCents: sql.cents, gapCents: 10_000_000 - sql.cents, atRisk: true });
    expect(b.content.goal!.openProposals.cents).toBe(4_000_00);
    expect(b.content.counts.waitingLeads).toBe(1);
    const list = await items(o.ws, "2026-11-16");
    expect(list.map((i) => i.opportunity_id)).toEqual([lead, late]);
    for (const i of list) {
      expect(i.href).toBe(`/funil/${i.opportunity_id}`);
      expect(i.score).toBe(i.reasons.reduce((t, r) => t + r.points, 0));
    }
    expect(JSON.stringify([b.content, list])).not.toMatch(/probabilidade de \d/i);
    expect(b.content.limitations.join(" ")).toContain("Margem");
    expect(b.content.freshness.find((f) => f.source === "Mídia paga")).toMatchObject({ status: "sem dados", asOf: null });
  });

  it("decisões: aprovar uma vez, assumir, pausar, devolver, rejeitar; refazer não apaga", async () => {
    const [first, second] = await items(o.ws, "2026-11-16");
    const act = (id: string, action: Parameters<typeof decideItem>[3], note = "") => decideItem(db, o.ws, id, action, o.user, note);
    const both = await Promise.all([act(first.id, "approve"), act(first.id, "approve")]);
    expect(both.filter(Boolean)).toHaveLength(1);
    const crm = () => q<{ assignee_id: string | null; done_at: string | null }>("select assignee_id,done_at from tasks where workspace_id=$1", [o.ws]);
    expect(await crm()).toEqual([{ assignee_id: null, done_at: null }]);
    expect(await act(first.id, "take_over")).toBe(true);
    expect(await crm()).toEqual([{ assignee_id: o.user, done_at: null }]);
    expect(await act(second.id, "reject")).toBe(false); // sem motivo
    expect(await act(second.id, "pause")).toBe(true);
    expect(await act(second.id, "resume")).toBe(true);
    expect(await act(second.id, "return", "falta o valor")).toBe(true);
    await generateBriefing(db, o.ws, NOW);
    expect((await items(o.ws, "2026-11-16")).map((i) => i.status)).toEqual(["taken_over", "returned"]);
    expect(await q("select 1 from director_briefings where workspace_id=$1", [o.ws])).toHaveLength(1);
    expect(await act(second.id, "reject", "não vale o esforço")).toBe(true);
    await generateBriefing(db, o.ws, at("2026-11-17", "15:00"));
    // A decisão acompanha o item no dia seguinte: nada de aprovar de novo nem tarefa em dobro.
    const next = await items(o.ws, "2026-11-17");
    expect(next.map((i) => [i.opportunity_id, i.status])).toEqual([[lead, "taken_over"]]);
    expect(await act(next[0].id, "approve")).toBe(false);
    expect(await crm()).toHaveLength(1);
    expect((await q<{ late: boolean }>("select due_at < now() late from tasks where workspace_id=$1", [o.ws]))[0].late).toBe(false);
    const { ws } = await operation("intrusa");
    expect(await decideItem(db, ws, first.id, "pause", o.user, "")).toBe(false);
  });

  it("vendedor não lê o briefing nem escreve pela API", async () => {
    const sales = crypto.randomUUID();
    await q("insert into auth.users (id,email) values ($1,'v@teste.invalid')", [sales]);
    await q("insert into memberships (workspace_id,user_id,role) values ($1,$2,'sales')", [o.ws, sales]);
    await asUser(pg, sales, async () => {
      expect(await q("select 1 from director_briefings")).toHaveLength(0);
      expect(await q("select 1 from director_items")).toHaveLength(0);
    });
    await asUser(pg, o.user, async () => {
      expect((await q("select 1 from director_briefings")).length).toBeGreaterThan(0);
      expect(await q("update director_items set status='approved' returning 1")).toHaveLength(0);
    });
  });

  it("alerta só com contagens, um por dia", async () => {
    const found = (await collect(db, o.ws, tz, NOW)).filter((f) => f.category === "goal_risk" || f.category === "briefing_ready");
    expect(found.map((f) => [f.category, f.ids])).toEqual([["briefing_ready", ["2026-11-16"]], ["goal_risk", ["2026-11-16"]]]);
    expect(found.map((f) => f.title).join(" ")).not.toMatch(/lead sem resposta|R\$/);
  });

  it("revisão semanal compara o previsto guardado com o realizado", async () => {
    await o.opp("venda da semana", { stage_id: o.stage.won, won_at: "2026-11-18T12:00:00Z" }, 1_500_00);
    await weeklyReview(db, o.ws, at("2026-11-23", "15:00"));
    const r = (await loadBriefing(db, o.ws, "weekly"))!.content;
    const first = (await loadBriefing(db, o.ws, "daily", "2026-11-16"))!.content.goal!;
    // Semana de 16 a 22/11 com feriado no dia 20: 4 dias úteis.
    expect(r.review).toMatchObject({ from: "2026-11-16", to: "2026-11-22", requiredCents: first.requiredPerDayCents! * 4, requiredFrom: "2026-11-16", actualCents: 1_500_00, orders: 1 });
    expect(r.review!.items.planned).toBe(2);
    await weeklyReview(db, ws2(), at("2026-11-23", "15:00"));
    expect((await loadBriefing(db, ws2(), "weekly"))!.content.review!.requiredCents).toBeNull();
  });
  const ws2 = () => other!;
  let other: string;
  beforeAll(async () => { other = (await operation("sem-historico")).ws; });

  it("execução autônoma aciona o ciclo uma vez, e não quando ele já tem agenda", async () => {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
    for (const [slug, hours, cycles] of [["auto", null, 1], ["agendado", 24, 0]] as const) {
      const { ws } = await operation(slug);
      await q("update agent_configs set autonomy='execute', schedule_hours=$2 where workspace_id=$1", [ws, hours]);
      for (const n of [1, 2]) {
        const id = (await q<{ id: string }>(`insert into agent_tasks (workspace_id,agent,kind,title,input) values ($1,'director','director.briefing',$3,$2) returning id`,
          [ws, JSON.stringify({ day }), `Briefing ${n}`]))[0].id;
        expect(await executeTask(db, id, deps)).toBe("done");
      }
      expect(await q("select 1 from agent_tasks where workspace_id=$1 and kind='director.cycle'", [ws])).toHaveLength(cycles);
    }
  });

  it("o agente roda sem chave de IA, sem valores na tarefa; atrasada não grava", async () => {
    const { ws, opp } = await operation("agente");
    await opp("lead", { inbound_at: "2026-11-13T12:00:00Z" });
    await scheduleDirector(db, new Date());
    const run = async (day: string) => {
      const id = (await q<{ id: string }>(`insert into agent_tasks (workspace_id,agent,kind,title,input) values ($1,'director','director.briefing','Briefing',$2) returning id`,
        [ws, JSON.stringify({ day })]))[0].id;
      expect(await executeTask(db, id, deps)).toBe("done");
      return (await q<{ output: unknown; summary: string }>("select output,summary from agent_tasks where id=$1", [id]))[0];
    };
    await run("2020-01-01");
    expect(await loadBriefing(db, ws)).toBeNull();
    const done = await run(new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date()));
    expect(JSON.stringify(done)).not.toMatch(/Cents/);
    expect(await loadBriefing(db, ws)).not.toBeNull();
  });

  it("sem a migração 0032 nada quebra", async () => {
    const bare = await freshDb();
    await bare.exec("drop table director_items, director_briefings");
    const { ws } = await seedWorkspace(bare, "antiga");
    const client = pgClient(bare);
    expect(await generateBriefing(client, ws, at("2026-11-16", "15:00"))).toBeNull();
    expect(await loadBriefing(client, ws)).toBeNull();
    expect(await collect(client, ws, tz)).toEqual([]);
  }, 60_000);

  it("aprovar aciona a Skill publicada; aviso de outra tela não se aprova; contato e pedido só de fato", async () => {
    const { ws, user, opp, stage } = await operation("skill");
    const lead = await opp("lead", { inbound_at: "2026-11-13T12:00:00Z" });
    await q("insert into radar_settings (workspace_id,icp) values ($1,'Indústrias com eventos')", [ws]);
    await installCatalog(db, ws, user);
    for (const slug of ["qualificar-empresa", "analisar-oportunidade"])
      await q(`update skill_versions set status='published' where workspace_id=$1 and skill_id=(select id from skills where workspace_id=$1 and slug=$2)`, [ws, slug]);
    await q("insert into approvals (workspace_id,action_kind,subject,title,content,content_hash,expires_at) values ($1,'k','s','Pedido','{}','h','2099-01-01')", [ws]);
    await generateBriefing(db, ws, at("2026-11-16", "15:00"));
    const list = await items(ws, "2026-11-16");
    const item = list.find((i) => i.opportunity_id === lead)!;
    expect(await decideItem(db, ws, list.find((i) => i.key.startsWith("approval:"))!.id, "approve", user, "")).toBe(false);
    expect(await decideItem(db, ws, item.id, "approve", user, "")).toBe(true);
    expect((await q<{ kind: string }>("select t.kind from director_items i join agent_tasks t on t.id=i.skill_task_id where i.id=$1", [item.id]))[0].kind).toBe("skill.run");
    expect(await q("select 1 from tasks where workspace_id=$1", [ws])).toHaveLength(0);

    const read = async () => (await outcomes(db, ws, await q(
      "select id,to_char(day,'YYYY-MM-DD') as day,opportunity_id,agent_task_id,crm_task_id,skill_task_id from director_items where id=$1", [item.id]), at("2026-11-22"))).get(item.id);
    await q("insert into activities (workspace_id,opportunity_id,kind,body,occurred_at) values ($1,$2,'stage','x','2026-11-17T12:00:00Z')", [ws, lead]);
    expect(await read()).toBeUndefined();
    await q("update opportunities set won_at='2026-11-18T12:00:00Z', stage_id=$2, loss_reason='preço' where id=$1", [lead, stage.won]);
    expect(await read()).toBeUndefined();
    await q("update opportunities set loss_reason=null where id=$1", [lead]);
    expect(await read()).toBe("pedido fechado");
  });
});
