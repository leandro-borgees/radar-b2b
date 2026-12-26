/** Fechamento mensal, margem, delegação, reputação no briefing e pesquisa pós-venda, no banco das migrações. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { sendDraft, sendDue } from "@/modules/cadence/send";
import { generateBriefing, loadBriefing } from "@/modules/director/briefing";
import { decideItem } from "@/modules/director/decisions";
import { monthlyClose, weeklyReview } from "@/modules/director/review";
import { prepareSurveys } from "@/modules/reputation/survey";
import { createTasks, dueActions } from "@/modules/retention/followup";
import { syncRetention } from "@/modules/retention/service";
import * as skills from "@/modules/skills/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const tz = "America/Sao_Paulo";
let pg: PGlite, db: SupabaseClient, ws: string, user: string;
const q = async <T = Record<string, string>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const id = async (sql: string, p: unknown[] = []) => (await q<{ id: string }>(sql + " returning id", p))[0].id;
const stage: Record<string, string> = {};

async function opp(title: string, o: { won?: string; contact?: string | null; total?: number; status?: string; cost?: number } = {}) {
  const oid = await id("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id,won_at,created_at,next_action_at) values ($1,$2,$3,'t',$4,$5,'2026-10-01',$6)",
    [ws, o.won ? stage.won : stage.open, title, o.contact ?? null, o.won ?? null, o.won ? null : "2026-11-10T12:00:00Z"]);
  if (!o.total) return { oid, quote: "", version: "" };
  const quote = await id("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'x')", [ws, oid]);
  const version = await id(`insert into quote_versions (workspace_id,quote_id,version,status,total_cents,valid_until,published_at,items)
    values ($1,$2,1,'draft',$3,'2099-01-01',null,'[{"description":"Caneca","quantity":10,"unit_price_cents":100}]')`, [ws, quote, o.total]);
  if (o.cost) await q("insert into quote_version_costs (workspace_id,quote_version_id,supply_cents) values ($1,$2,$3)", [ws, version, o.cost]);
  await q("update quote_versions set status=$2, supply_confirmed=true, published_at='2026-10-02' where id=$1", [version, o.status ?? "approved"]);
  return { oid, quote, version };
}
async function delivered(quote: string, version: string, day: string) {
  // O vínculo com a versão é feito pelo gatilho quando o link de aprovação nasce.
  const art = await id("insert into art_versions (workspace_id,quote_id,version,storage_path,status,token_hash) values ($1,$2,1,$3,'pending',$4)",
    [ws, quote, `${ws}/art/${crypto.randomUUID()}/${crypto.randomUUID()}.png`, version]);
  await q("update art_versions set status='approved' where id=$1", [art]);
  const order = await id("insert into production_orders (workspace_id,quote_version_id,art_version_id,spec,quantity,status,created_at) values ($1,$2,$3,'{}',10,'delivered','2026-10-05')", [ws, version, art]);
  await q("insert into production_events (workspace_id,order_id,status,occurred_at) values ($1,$2,'delivered',$3)", [ws, order, `${day}T12:00:00Z`]);
}

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "dr"));
  for (const [i, kind] of ["open", "won"].entries())
    stage[kind] = await id("insert into funnel_stages (workspace_id,name,position,kind) values ($1,$2,$3,$2)", [ws, kind, i]);
}, 60_000);

describe("fechamento, margem e delegação", () => {
  const NOW = new Date("2026-11-16T15:00:00Z");

  it("fecha o mês anterior só com pedidos válidos; margem só onde há custo", async () => {
    await opp("com custo", { won: "2026-10-10T12:00:00Z", total: 3_000_00, cost: 1_000_00 });
    await opp("sem custo", { won: "2026-10-11T12:00:00Z", total: 2_000_00 });
    const partial = await opp("custo pendente", { won: "2026-10-14T12:00:00Z", total: 1_000_00, cost: 100_00, status: "draft" });
    await q("update quote_version_costs set pending_costs='{Gravação}' where quote_version_id=$1", [partial.version]);
    await q("update quote_versions set status='approved' where id=$1", [partial.version]);
    const test = await opp("teste", { won: "2026-10-12T12:00:00Z", total: 9_000_00 });
    await q("insert into revenue_exclusions (workspace_id,opportunity_id,reason) values ($1,$2,'test')", [ws, test.oid]);
    const off = await opp("cancelado", { won: "2026-10-13T12:00:00Z", total: 8_000_00 });
    await q("insert into finance_entries (workspace_id,quote_id,kind,amount_cents) values ($1,$2,'cancellation',800000)", [ws, off.quote]);

    await monthlyClose(db, ws, NOW);
    expect((await loadBriefing(db, ws, "monthly"))!.content.close).toMatchObject({
      from: "2026-10-01", to: "2026-10-31", orders: 3, actualCents: 6_000_00, targetCents: null, forecastCents: null,
      cancelledOrders: 1, excludedOrders: 1, marginCents: 2_000_00, withoutCost: 2,
    });
  });

  it("margem entra na prioridade sem chegar à Skill; delegar exige membro comercial ativo", async () => {
    const known = await opp("com margem", { total: 4_000_00, status: "published", cost: 1_000_00 });
    const unknown = await opp("sem margem", { total: 4_000_00, status: "published" });
    await generateBriefing(db, ws, NOW);
    const rows = await q<{ id: string; opportunity_id: string; score: number; reasons: { factor: string; reason: string }[] }>(
      "select id,opportunity_id,score,reasons from director_items where workspace_id=$1 and opportunity_id is not null", [ws]);
    const of = (o: string) => rows.find((r) => r.opportunity_id === o)!;
    expect(of(known.oid).score).toBeGreaterThan(of(unknown.oid).score);
    expect(of(unknown.oid).reasons.find((r) => r.factor === "margem")!.reason).toContain("não informada");

    await q("insert into radar_settings (workspace_id,icp) values ($1,'Indústrias') on conflict (workspace_id) do update set icp='Indústrias'", [ws]);
    vi.spyOn(skills, "listSkills").mockResolvedValueOnce([{ slug: "analisar-oportunidade", suspended_at: null, live: { id: "v", status: "published" } }] as never);
    const run = vi.spyOn(skills, "requestRun").mockRejectedValueOnce(new Error("sem IA"));
    expect(await decideItem(db, ws, of(known.oid).id, "approve", user, "")).toBe(true);
    expect(JSON.stringify(run.mock.calls[0][3])).not.toMatch(/Margem da|não informada/);
    vi.restoreAllMocks();

    const seller = crypto.randomUUID(), gone = crypto.randomUUID();
    for (const [u, revoked] of [[seller, null], [gone, "2026-01-01"]] as const) {
      await q("insert into auth.users (id,email) values ($1,$2)", [u, `${u}@teste.invalid`]);
      await q("insert into memberships (workspace_id,user_id,role,revoked_at) values ($1,$2,'sales',$3)", [ws, u, revoked]);
    }
    const item = of(known.oid).id;
    expect(await decideItem(db, ws, item, "delegate", user, "", gone)).toBe(false);
    expect(await decideItem(db, ws, item, "delegate", user, "", crypto.randomUUID())).toBe(false);
    expect(await decideItem(db, ws, item, "delegate", user, "", seller)).toBe(true);
    expect(await q("select t.assignee_id,i.status from director_items i join tasks t on t.id=i.crm_task_id where i.id=$1", [item]))
      .toEqual([{ assignee_id: seller, status: "taken_over" }]);
  });

  it("sugestões citam dados; sem dados não há sugestão inventada", async () => {
    const r = (await weeklyReview(db, ws, new Date("2026-11-23T15:00:00Z")))!;
    expect(r.suggestions!.every((s) => /\d/.test(s.text))).toBe(true);
    expect(r.experiments).toEqual([]);
    await q(`insert into experiments (workspace_id,name,hypothesis,metric,variants,status,started_at)
      values ($1,'Assunto curto','Responde mais','reply','["A","B"]','running','2026-11-01')`, [ws]);
    await q("insert into director_items (workspace_id,day,key,title,href,score,next_action,status) values ($1,'2026-11-17','x','t','/x',1,'a','rejected')", [ws]);
    const again = (await weeklyReview(db, ws, new Date("2026-11-23T15:00:00Z")))!;
    expect(again.suggestions!.map((s) => s.text).join(" ")).toContain("1 ação(ões) rejeitada(s)");
    expect(again.experiments).toEqual([{ name: "Assunto curto", hypothesis: "Responde mais", measure: "sem dados suficientes" }]);
    const empty = await seedWorkspace(pg, "vazia");
    expect((await weeklyReview(db, empty.ws, new Date("2026-11-23T15:00:00Z")))!.suggestions).toEqual([]);
  });

  it("feedback negativo e achado retido entram no briefing sem dado pessoal", async () => {
    const fid = await id(`insert into feedback_items (workspace_id,source,entry,dedupe_key,received_on,author_label,body,category,sentiment,urgency,confidence)
      values ($1,'email','manual','k1','2026-11-15','Maria Souza','Atrasou, péssimo','delay','negative','high','high')`, [ws]);
    await q(`insert into quality_findings (workspace_id,channel,origin,subject_id,content_hash,result,severity,status,created_at)
      values ($1,'email','automated','s','h','BLOQUEADO','hard','open','2026-11-01')`, [ws]);
    await generateBriefing(db, ws, NOW);
    const items = await q<{ id: string; key: string; title: string }>("select id,key,title from director_items where workspace_id=$1", [ws]);
    const item = items.find((i) => i.key === `feedback:${fid}`)!;
    expect(item.title).toContain("Atraso");
    expect(items.some((i) => i.key.startsWith("quality:"))).toBe(true);
    const content = (await loadBriefing(db, ws))!.content;
    expect(content.counts).toMatchObject({ negativeFeedback: 1, qualityHeld: 1 });
    expect(JSON.stringify([content, items])).not.toMatch(/Maria|péssimo/);
    expect(await decideItem(db, ws, item.id, "take_over", user, "")).toBe(false);
    expect(await decideItem(db, ws, item.id, "approve", user, "")).toBe(false);
  });

  it("sem a migração 0044 o fechamento não grava e nada quebra", async () => {
    await q("delete from director_briefings where kind='monthly'");
    await pg.exec(`alter table director_briefings drop constraint director_briefings_kind_check;
      alter table director_briefings add constraint director_briefings_kind_check check (kind in ('daily','weekly'));`);
    expect(await monthlyClose(db, ws, NOW)).toBeNull();
    expect(await loadBriefing(db, ws, "monthly")).toBeNull();
  });
});

describe("pesquisa pós-venda", () => {
  const today = "2026-11-16", now = new Date("2026-11-16T15:00:00Z");
  const sync = () => syncRetention(db, ws, { today, timezone: tz });
  const drafts = () => q<{ id: string; status: string; contact_id: string; idempotency_key: string }>(
    "select id,status,contact_id,idempotency_key from outreach_messages where workspace_id=$1 order by created_at", [ws]);

  it("rascunho sem duplicar, envio só por pessoa, descadastro bloqueia", async () => {
    await q(`insert into radar_settings (workspace_id,channels) values ($1,$2) on conflict (workspace_id) do update set channels=excluded.channels`,
      [ws, JSON.stringify({ email: { mode: "auto", fromEmail: "contato@loja.invalid", footer: "Loja", inbound: true } })]);
    const person = (name: string) => id("insert into contacts (workspace_id,name,email,source) values ($1,$2,$3,'t')", [ws, name, `${name}@cliente.invalid`]);
    const ana = await person("ana"), bia = await person("bia");
    for (const contact of [ana, bia, null]) {
      const o = await opp(`entregue ${contact}`, { won: "2026-10-03T12:00:00Z", contact, total: 1_000_00 });
      await delivered(o.quote, o.version, "2026-11-01");
    }
    await sync();
    await q("insert into suppressions (workspace_id,channel,value,reason) values ($1,'email','bia@cliente.invalid','pediu')", [ws]);
    await createTasks(db, ws, await dueActions(db, ws, today));

    expect(await prepareSurveys(db, ws, today)).toEqual({ prepared: 1, withoutChannel: 2 });
    expect((await prepareSurveys(db, ws, today)).prepared).toBe(0);
    const [draft] = await drafts();
    expect(draft).toMatchObject({ status: "draft", contact_id: ana });
    expect((await sendDue(db, ws, { provider: null, now })).simulated).toBe(0);
    expect(await sendDraft(db, ws, draft.id, { provider: null, now })).toEqual({ status: "simulated" });

    // Descadastro depois do rascunho: o envio é recusado na hora.
    await q("insert into suppressions (workspace_id,channel,value,reason) values ($1,'email','ana@cliente.invalid','pediu')", [ws]);
    expect(await sendDraft(db, ws, draft.id, { provider: null, now })).toMatchObject({ status: "blocked" });

    // Sem tarefa de retenção (caminho do botão), a ação encerrada também descarta o rascunho.
    await q("delete from tasks where workspace_id=$1 and kind='retention'", [ws]);
    await q("update retention_actions set status='dismissed' where workspace_id=$1", [ws]);
    await prepareSurveys(db, ws, today);
    expect((await drafts()).map((d) => d.status)).toEqual(["discarded"]);
  });
});
