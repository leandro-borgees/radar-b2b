import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { analyze, saveRecommendations } from "@/modules/ads/analysis";
import { executeAdChange, reconcileAdChange, requestAdChange, type Change } from "@/modules/ads/executor";
import { ProviderError } from "@/modules/ads/http";
import { recordLead } from "@/modules/ads/lead-intake";
import { parseGoogleLead } from "@/modules/ads/leads";
import { recommend, type MetricRow } from "@/modules/ads/recommend";
import { parseTermsCsv, storeTerms } from "@/modules/ads/terms";
import { moveStage } from "@/modules/crm/service";
import { DEFAULT_STAGES } from "@/modules/crm/types";
import { syncTouchpoints } from "@/modules/marketing/attribution";
import { CHANNEL_CATALOG, channelDef, classify, shownStatus, statusProblem } from "@/modules/marketing/channels";
import { buildReport, indicators } from "@/modules/marketing/report";
import { loadAttribution } from "@/modules/marketing/report-data";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const TZ = "America/Sao_Paulo";

describe("canais", () => {
  it("cobre a seção 17 com chaves únicas aceitas pelo banco", () => {
    expect(CHANNEL_CATALOG).toHaveLength(20);
    expect(new Set(CHANNEL_CATALOG.map((c) => c.key)).size).toBe(20);
    for (const c of CHANNEL_CATALOG) expect(c.key).toMatch(/^[a-z_]{2,30}$/);
  });
  it("classifica pela origem e pelos UTMs", () => {
    expect(classify({ channel: "google_ads" })).toBe("google_ads");
    expect(classify({ channel: "instagram_ads" })).toBe("meta_ads");
    expect(classify({ channel: "site", utm_source: "google", utm_medium: "organic" })).toBe("seo");
    expect(classify({ channel: "site", utm_source: "instagram" })).toBe("instagram_organic");
    expect(classify({ channel: "meta_ads", utm_campaign: "remarketing-natal" })).toBe("remarketing");
    expect(classify({ channel: "manual" })).toBeNull();
  });
  it("não deixa declarar integração que não existe", () => {
    expect(statusProblem(channelDef("seo")!, "homologated", true, true)).toBeTruthy();
    expect(statusProblem(channelDef("google_ads")!, "partial", false, true)).toBeTruthy();
    expect(statusProblem(channelDef("google_ads")!, "homologated", true, false)).toBeTruthy();
    expect(statusProblem(channelDef("seo")!, "manual", false, false)).toBeNull();
    expect([shownStatus(undefined, true), shownStatus("homologated", false), shownStatus(undefined, null)])
      .toEqual(["partial", "not_connected", "not_connected"]);
  });
});

describe("indicadores", () => {
  const lead = (id: string, extra = {}) => ({
    id, company_id: "c", contact_id: null, qualified_at: null, won_at: null, attributed_origin: null, ...extra,
  });
  it("divisor zero ou dado ausente vira não disponível, nunca zero", () => {
    const empty = indicators([], new Map(), 1000, null);
    expect([empty.cplCents, empty.cacCents, empty.cpqlCents, empty.closeRate]).toEqual([null, null, null, null]);
    const noSpend = indicators([lead("1")], new Map(), null, null);
    expect([noSpend.spendCents, noSpend.cplCents, noSpend.roas]).toEqual([null, null, null]);
    const noValue = indicators([lead("1", { won_at: "x" })], new Map(), 1000, null);
    expect([noValue.revenueCents, noValue.marginCents, noValue.roas, noValue.contributionCents]).toEqual([null, null, null, null]);
    expect(indicators([lead("1")], null, 1000, null).revenueCents).toBeNull();
  });
  it("calcula CAC por cliente distinto, ROAS e contribuição", () => {
    const sales = new Map([["1", { opportunityId: "1", netCents: 3000, costCents: 1000 }], ["2", { opportunityId: "2", netCents: 1000, costCents: 500 }]]);
    const r = indicators([lead("1", { won_at: "x", qualified_at: "x" }), lead("2", { won_at: "x" }), lead("3")], sales, 1000, 200);
    expect(r).toMatchObject({ customers: 1, cacCents: 1200, cplCents: 400, cpqlCents: 1200, roas: 4, contributionCents: 1300 });
  });
});

describe("relatório por canal", () => {
  const lead = (id: string, origin: Record<string, string>) => ({
    id, company_id: id, contact_id: null, qualified_at: null, won_at: "x", attributed_origin: origin,
  });
  const sales = new Map(["g", "r", "m"].map((id) => [id, { opportunityId: id, netCents: 1000, costCents: 100 }]));
  const spend = (channel: string, id: string) => ({ channel, campaign_external_id: id, currency: "BRL", cost_cents: 500, source: "api" });
  const google = lead("g", { channel: "google_ads", campaign_id: "1", utm_campaign: "remarketing" });

  it("ROAS total não conta indicação e remarketing pago fica junto do gasto", () => {
    const r = buildReport({ leads: [google, lead("r", { channel: "referral" })], sales, spend: [spend("google_search", "1")], monthlyCosts: [], days: 30 });
    expect(r.channels.find((c) => c.channel === "google_ads")).toMatchObject({ leads: 1, roas: 2 });
    expect(r.total.roas).toBe(2);
  });
  it("canal pago sem mídia importada não vira custo zero", () => {
    const r = buildReport({
      leads: [google, lead("m", { channel: "meta_ads", campaign_id: "2" })], sales, spend: [spend("instagram", "2")],
      monthlyCosts: [{ channel: "google_ads", monthly_cost_cents: 300 }], days: 30,
    });
    expect(r.channels.find((c) => c.channel === "google_ads")).toMatchObject({ cplCents: null, cacCents: null, contributionCents: null });
    expect([r.total.cplCents, r.total.contributionCents, r.total.roas]).toEqual([null, null, null]);
  });
});

describe("recomendações e termos", () => {
  const row = (extra: Partial<MetricRow>): MetricRow => ({
    channel: "google_search", campaign_external_id: "10", creative_key: "", currency: "BRL", source: "api",
    cost_cents: 5000, impressions: 5000, clicks: 200, ...extra,
  });
  it("amostra insuficiente, rastreamento ausente, desperdício e termo", () => {
    expect(recommend({ metrics: [row({ clicks: 5 })], terms: [], leads: new Map() })[0]).toMatchObject({ kind: "sample", confidence: "insufficient" });
    expect(recommend({ metrics: [row({})], terms: [], leads: new Map() })[0].kind).toBe("tracking");
    const other = row({ campaign_external_id: "11", clicks: 5 });
    const found = (gaps?: Set<string>) => recommend({ metrics: [row({}), other], terms: [], leads: new Map([["11", 1]]), gaps })[0].kind;
    expect(found()).toBe("waste");
    // Lead pago sem campanha no mesmo canal: pode ser desta campanha.
    expect(found(new Set(["google_search"]))).toBe("tracking");
    // Lead identificado só em outro canal não prova que o rastreamento deste funciona.
    expect(recommend({ metrics: [row({}), { ...other, channel: "instagram" }], terms: [], leads: new Map([["11", 1]]) })[0].kind).toBe("tracking");
    expect(recommend({ metrics: [row({ source: "demo" })], terms: [], leads: new Map() })).toEqual([]);
    const term = { campaign_external_id: "10", term: "grátis", cost_cents: 500, clicks: 6, conversions: 0, source: "file" };
    expect(recommend({ metrics: [], terms: [term, term], leads: new Map() })[0]).toMatchObject({ kind: "negative_term", sample_size: 12 });
    expect(recommend({ metrics: [], terms: [{ ...term, clicks: 50, conversions: 1 }], leads: new Map() })).toEqual([]);
  });
  it("CSV soma linhas repetidas e recusa valor inválido", () => {
    const head = "data;campanha_id;termo;custo;cliques;conversoes\n";
    expect(parseTermsCsv(`${head}2026-12-20;10;Caneca;1,00;2;0\n20/12/2026;10;caneca;2,00;3;1`).rows)
      .toEqual([expect.objectContaining({ term: "caneca", cost_cents: 300, clicks: 5, conversions: 1 })]);
    expect(parseTermsCsv(`${head}2026-13-40;10;x;1;2;0`).errors).toHaveLength(1);
  });
});

describe("fluxo no banco", () => {
  let pg: PGlite, db: SupabaseClient, ws: string, user: string, accountA: string, accountB: string, campaign: string;
  const one = async <T>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows[0];
  const count = async (table: string) => Number((await one<{ n: string }>(`select count(*) n from ${table}`)).n);
  const account = async (external: string, name: string) => (await one<{ id: string }>(
    "insert into connections (workspace_id, provider, external_account_id, display_name, status) values ($1,'google_ads',$2,$3,'connected') returning id",
    [ws, external, name])).id;

  beforeAll(async () => {
    pg = await freshDb();
    // Depois de promovido a migração, freshDb já aplica.
    const pending = join(__dirname, "..", "supabase", "pending", "f.sql");
    if (existsSync(pending)) await pg.exec(readFileSync(pending, "utf8"));
    db = pgClient(pg);
    ({ ws, user } = await seedWorkspace(pg, "mkt"));
    for (const [position, s] of DEFAULT_STAGES.entries()) {
      await pg.query("insert into funnel_stages (workspace_id, name, kind, position) values ($1,$2,$3,$4)", [ws, s.name, s.kind, position + 1]);
    }
    accountA = await account("111", "Conta A");
    accountB = await account("222", "Conta B");
    campaign = (await one<{ id: string }>(
      "insert into campaigns (workspace_id, connection_id, channel, name, daily_budget_cents, external_id, status) values ($1,$2,'google_search','Brindes',2000,'900','paused') returning id",
      [ws, accountB])).id;
  }, 60_000);

  it("lead vira venda e o relatório sai pela origem; repetir não muda nada", async () => {
    const lead = parseGoogleLead({ lead_id: "L1", form_id: 7, campaign_id: 900, gcl_id: "g1", creative_id: 33,
      user_column_data: [{ column_id: "FULL_NAME", string_value: "Ana" }, { column_id: "PHONE_NUMBER", string_value: "+5511999998888" }] })!;
    const from = { id: accountB, external_account_id: "222" };
    expect(await recordLead(db, ws, lead, from)).toBe("saved");
    expect(await recordLead(db, ws, lead, from)).toBe("duplicate");
    expect([await count("opportunities"), await count("touchpoints")]).toEqual([1, 1]);
    const opp = await one<{ id: string; first_origin: Record<string, string> }>("select id, first_origin from opportunities");
    expect(opp.first_origin).toMatchObject({ connection_id: accountB, account_id: "222", campaign_id: "900", ad_id: "33", form_id: "7", gclid: "g1" });

    await moveStage(db, db, ws, opp.id, "Qualificada");
    const quote = (await one<{ id: string }>("insert into quotes (workspace_id, opportunity_id, billed_by) values ($1,$2,'Teste') returning id", [ws, opp.id])).id;
    await pg.query("insert into quote_versions (workspace_id, quote_id, version, status, total_cents, valid_until) values ($1,$2,1,'approved',10000,'2027-12-31')", [ws, quote]);
    await moveStage(db, db, ws, opp.id, "Ganha");
    await moveStage(db, db, ws, opp.id, "Ganha");

    const events = (await pg.query<{ kind: string; status: string; payload: { connectionId?: string } }>(
      "select kind, status, payload from conversion_events order by kind")).rows;
    expect(events.map((e) => [e.kind, e.payload.connectionId])).toEqual([["qualified_quote", accountB], ["sale_won", accountB]]);
    await expect(pg.query(
      "insert into conversion_events (workspace_id, opportunity_id, provider, kind, event_id, occurred_at) values ($1,$2,'meta','sale_won','x',now())",
      [ws, opp.id])).rejects.toThrow();

    const today = new Date().toISOString().slice(0, 10);
    await pg.query("insert into ad_metrics (workspace_id, channel, campaign_external_id, day, cost_cents, source) values ($1,'google_search','900',$2,2500,'file')", [ws, today]);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
    const report = await loadAttribution(db, ws, "owner", { from: today < day ? today : day, to: today < day ? day : today }, TZ);
    expect(report.channels.find((c) => c.channel === "google_ads")).toMatchObject({
      leads: 1, qualified: 1, won: 1, spendCents: 2500, cplCents: 2500, cacCents: 2500, revenueCents: 10000, roas: 4, marginCents: null,
    });
    expect(report.campaigns[0]).toMatchObject({ campaign: "900", leads: 1 });
  });

  it("anúncio importado depois do lead ainda liga à campanha; pedido do site vira interação", async () => {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
    await pg.query("insert into opportunities (workspace_id, stage_id, title, signal, signal_reason, attributed_origin, first_origin) select $1, stage_id, 'Meta', signal, signal_reason, $2, $2 from opportunities limit 1",
      [ws, JSON.stringify({ channel: "meta_ads", ad_id: "555" })]);
    await pg.query("insert into ad_metrics (workspace_id, channel, campaign_external_id, creative_key, day, cost_cents, source) values ($1,'instagram','901','555',$2,100,'file')", [ws, day]);
    const report = await loadAttribution(db, ws, "owner", { from: day, to: day }, TZ);
    expect(report.channels.find((c) => c.channel === "meta_ads")).toMatchObject({ unmatched: false, leads: 1, cplCents: 100 });

    await pg.query("insert into quote_requests (workspace_id, protocol, idempotency_key, name, phone, origin, opportunity_id) select $1,'P-1','k1','Ana','11999998888','{\"channel\":\"site\"}', id from opportunities limit 1", [ws]);
    expect(await syncTouchpoints(db, ws)).toBe(1);
    expect(await syncTouchpoints(db, ws)).toBe(0);
  });

  it("recomendações são gravadas uma vez e o descarte é respeitado", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await storeTerms(db, ws, [{ campaign_external_id: "900", term: "grátis", day: today, cost_cents: 900, clicks: 15, conversions: 0, source: "file" }]);
    const list = await analyze(db, ws, TZ);
    expect((await saveRecommendations(db, ws, list)).created).toBeGreaterThan(0);
    await pg.query("update ad_recommendations set status = 'dismissed'");
    expect((await saveRecommendations(db, ws, list)).created).toBe(0);
    expect((await pg.query("select 1 from ad_recommendations where status = 'open'")).rows).toHaveLength(0);
  });

  describe("executor", () => {
    let authorizationId: string;
    const change = (cents: number): Change => ({ authorizationId, campaignId: campaign, action: "set_budget", newDailyBudgetCents: cents });
    const authorize = async (perDay = 5) => (await one<{ id: string }>(
      `insert into ad_authorizations (workspace_id, connection_id, campaign_id, actions, max_daily_budget_cents, max_changes_per_day, expires_at, created_by)
       values ($1,$2,$3,'{set_budget}',5000,$4,now() + interval '1 day',$5) returning id`, [ws, accountB, campaign, perDay, user])).id;
    const approve = async (c: Change) => {
      const r = await requestAdChange(db, ws, c, TZ);
      expect(r.blockers).toEqual([]);
      await pg.query("update approvals set status = 'approved' where id = $1", [r.approvalId]);
      return r.approvalId!;
    };
    const run = (id: string, c: Change, apply = vi.fn(async () => {}), extra = {}) =>
      executeAdChange(db, ws, id, c, { timeZone: TZ, liveAds: true, apply, ...extra }).then((r) => ({ ...r, apply }));

    beforeAll(async () => { authorizationId = await authorize(); });

    it("acima do limite nem pede aprovação", async () => {
      expect((await requestAdChange(db, ws, change(5001), TZ)).blockers.join()).toContain("limite");
    });
    it("sem adaptador ou com a trava desligada fica em preparação e não gasta a aprovação", async () => {
      const id = await approve(change(3000));
      expect((await executeAdChange(db, ws, id, change(3000), { timeZone: TZ, liveAds: true })).status).toBe("blocked");
      expect((await run(id, change(3000), undefined, { liveAds: false })).apply).not.toHaveBeenCalled();
      expect((await one<{ status: string }>("select status from approvals where id = $1", [id])).status).toBe("approved");
    });
    it("adaptador: recusa 4xx falha; erro incerto é reconciliado pela leitura", async () => {
      await pg.query("delete from campaign_changes");
      const state = (cents: number) => ({ status: "paused" as const, budgetCents: cents, blockers: [] });
      const exec = async (cents: number, write: () => Promise<void>, ...reads: (number | null)[]) => {
        const id = await approve(change(cents));
        const read = vi.fn(async () => { const v = reads.shift(); if (v == null) throw new Error("fora do ar"); return state(v); });
        return executeAdChange(db, ws, id, change(cents), { timeZone: TZ, liveAds: true, adapter: { read, write } });
      };
      const timeout = async () => { throw new Error("tempo esgotado"); };
      expect((await exec(3100, async () => { throw new ProviderError("recusado", 400); }, 2000)).status).toBe("failed");
      expect((await exec(3200, timeout, 2000, 3200)).status).toBe("applied");
      expect((await exec(3300, timeout, 2000, null)).status).toBe("uncertain");
      // A mudança incerta segura a conta até a leitura mostrar o que houve.
      const held = await one<{ id: string }>("select id from ad_budget_reservations where status = 'uncertain'");
      const adapter = { read: vi.fn(async () => state(3300)), write: vi.fn(async () => {}) };
      expect(await reconcileAdChange(db, ws, held.id, { adapter, liveAds: true })).toBe("applied");
      expect(adapter.write).not.toHaveBeenCalled();
      const write = vi.fn(async () => {});
      expect((await exec(3400, write, 3400)).notice).toContain("já estava");
      expect(write).not.toHaveBeenCalled();
      await pg.query("delete from campaign_changes");
      await pg.query("update campaigns set daily_budget_cents = 2000 where id = $1", [campaign]);
    });
    it("aprovação expirada bloqueia", async () => {
      const id = await approve(change(3000));
      await pg.query("update approvals set expires_at = now() - interval '1 minute' where id = $1", [id]);
      const r = await run(id, change(3000));
      expect([r.status, r.apply.mock.calls.length]).toEqual(["blocked", 0]);
    });
    it("valor ou estado alterado depois da aprovação bloqueia", async () => {
      const id = await approve(change(3000));
      expect((await run(id, change(3500))).apply).not.toHaveBeenCalled();
      await pg.query("update campaigns set daily_budget_cents = 2100 where id = $1", [campaign]);
      expect((await run(id, change(3000))).apply).not.toHaveBeenCalled();
      await pg.query("update campaigns set daily_budget_cents = 2000 where id = $1", [campaign]);
    });
    it("aprovação válida executa uma única vez", async () => {
      const id = await approve(change(3000));
      expect((await run(id, change(3000))).status).toBe("applied");
      await pg.query("update campaigns set daily_budget_cents = 2000 where id = $1", [campaign]);
      expect((await run(id, change(3000))).apply).not.toHaveBeenCalled();
    });
    it("frequência diária e revogação bloqueiam", async () => {
      await pg.query("update ad_authorizations set max_changes_per_day = 1 where id = $1", [authorizationId]);
      expect((await requestAdChange(db, ws, change(3000), TZ)).blockers.join()).toContain("por dia");
      authorizationId = await authorize();
      const id = await approve(change(3000));
      await pg.query("update ad_authorizations set revoked_at = now() where id = $1", [authorizationId]);
      const r = await run(id, change(3000));
      expect(r.blockers.join()).toContain("revogada");
      expect(r.apply).not.toHaveBeenCalled();
    });
    it("outra conta não serve", async () => {
      authorizationId = (await one<{ id: string }>(
        `insert into ad_authorizations (workspace_id, connection_id, actions, max_daily_budget_cents, expires_at, created_by)
         values ($1,$2,'{set_budget}',5000,now() + interval '1 day',$3) returning id`, [ws, accountA, user])).id;
      expect((await requestAdChange(db, ws, change(100), TZ)).blockers.join()).toContain("conta autorizada");
    });
  });
});
