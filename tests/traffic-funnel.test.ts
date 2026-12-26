import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { analyze, saveRecommendations } from "@/modules/ads/analysis";
import { diagnose, loadFunnel, type FunnelLead } from "@/modules/ads/funnel";
import { queueReconciliations } from "@/modules/ads/reconcile-job";
import { DEFAULT_STAGES } from "@/modules/crm/types";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const TZ = "America/Sao_Paulo";
const NOW = new Date("2026-06-30T15:00:00Z");
const PERIOD = { from: "2026-06-01", to: "2026-06-30" };

describe("diagnóstico", () => {
  const lead = (extra: Partial<FunnelLead> = {}): FunnelLead =>
    ({ created_at: "2026-06-01T00:00:00Z", qualified_at: null, won_at: null, quoted_at: null, form: false, ...extra });
  const run = (leads: FunnelLead[] | null, clicks = 200, impressions = 10_000) =>
    diagnose({ delivery: { impressions, clicks, costCents: 1000 }, leads, marginCents: null, now: NOW }).map((d) => d.kind);

  it("só julga a etapa que tem amostra", () => {
    expect(run([], 10, 100)).toEqual(["sample"]);
    expect(run(null, 10, 100_000)).toEqual(["ctr"]);
    expect(run(Array.from({ length: 12 }, () => lead()), 200)).toEqual(["qualification"]);
  });
  it("não culpa a página quando o lead vem de formulário da plataforma, nem cobra orçamento recente", () => {
    expect(run([lead({ form: true })], 200)).not.toContain("landing_page");
    expect(run([lead()], 200)).toContain("landing_page");
    expect(run([], 200)).toEqual(["tracking"]);
    const recent = Array.from({ length: 6 }, () => lead({ qualified_at: "x", quoted_at: NOW.toISOString(), created_at: "2026-06-29T00:00:00Z" }));
    expect(run(recent, 10, 100)).not.toContain("closing");
  });
});

describe("funil por campanha", () => {
  let pg: PGlite, db: SupabaseClient, ws: string;
  const stage: Record<string, string> = {};
  const one = async (sql: string, params: unknown[]) => (await pg.query<{ id: string }>(sql, params)).rows[0]?.id;

  async function opp(o: { campaign?: string; won?: boolean; quote?: number; key: string }) {
    const id = await one(`insert into opportunities (workspace_id, stage_id, title, signal, signal_reason, signal_quality, attributed_origin, created_at, won_at, qualified_at)
      values ($1,$2,$3,'quote_received','r','high',$4,'2026-06-02',$5,'2026-06-02') returning id`,
      [ws, o.won ? stage.won : stage.open, o.key, JSON.stringify({ channel: "google_ads", campaign_id: o.campaign }), o.won ? "2026-06-10" : null]);
    if (o.quote !== undefined) {
      const q = await one("insert into quotes (workspace_id, opportunity_id, billed_by, created_at) values ($1,$2,'geo','2026-06-03') returning id", [ws, id]);
      await pg.query("insert into quote_versions (workspace_id, quote_id, version, status, total_cents, valid_until) values ($1,$2,1,'approved',$3,'2099-01-01')", [ws, q, o.quote]);
    }
    return id;
  }

  beforeAll(async () => {
    pg = await freshDb();
    db = pgClient(pg);
    ws = (await seedWorkspace(pg, "funil")).ws;
    for (const [i, s] of DEFAULT_STAGES.entries())
      stage[s.kind] ??= await one("insert into funnel_stages (workspace_id, name, position, kind) values ($1,$2,$3,$4) returning id", [ws, s.name, i, s.kind]);
    await pg.query(`insert into ad_metrics (workspace_id, channel, campaign_external_id, day, cost_cents, impressions, clicks, source)
      values ($1,'google_search','111','2026-06-05',10000,5000,100,'api'), ($1,'google_search','222','2026-06-05',5000,100,5,'api')`, [ws]);
    await opp({ campaign: "111", won: true, quote: 40000, key: "venda" });
    await opp({ campaign: "111", quote: 1000, key: "aberta" });
    const test = await opp({ campaign: "111", won: true, quote: 999999, key: "teste" });
    await pg.query("insert into revenue_exclusions (workspace_id, opportunity_id, reason) values ($1,$2,'test')", [ws, test]);
    await opp({ key: "sem campanha" });
  }, 60_000);

  it("liga custo a pedido válido e deixa desconhecido como null", async () => {
    const f = await loadFunnel(db, ws, "owner", PERIOD, TZ, "first", NOW);
    const [a, b] = ["111", "222"].map((id) => f.rows.find((r) => r.campaign === id)!);
    expect(a).toMatchObject({ impressions: 5000, clicks: 100, ctr: 0.02, cpcCents: 100, quoted: 2 });
    expect(a.indicators).toMatchObject({ leads: 2, won: 1, revenueCents: 40000, roas: 4, cacCents: 10000, cplCents: 5000, marginCents: null });
    expect(b.indicators).toMatchObject({ leads: 0, cplCents: null, cacCents: null });
    expect(f.paidWithoutCampaign).toBe(1);
  });

  it("sem acesso ao CRM, lead é desconhecido e não zero", async () => {
    const f = await loadFunnel(db, ws, "media", PERIOD, TZ, "first", NOW);
    expect(f.can.pipeline).toBe(false);
    expect(f.rows[0].quoted).toBeNull();
  });

  it("recomendações antigas sobrevivem junto das do funil", async () => {
    const list = await analyze(db, ws, TZ, NOW);
    await saveRecommendations(db, ws, list);
    const again = await saveRecommendations(db, ws, await analyze(db, ws, TZ, NOW));
    expect(again.created).toBe(0);
    expect(list.map((r) => r.kind)).toContain("sample");
    expect((await pg.query("select 1 from ad_recommendations where workspace_id = $1", [ws])).rows).toHaveLength(list.length);
  });

  it("não culpa a página de quem capta pelo formulário da plataforma", async () => {
    await pg.query(`insert into ad_metrics (workspace_id, channel, campaign_external_id, day, cost_cents, impressions, clicks, source)
      values ($1,'google_search','333','2026-06-05',10000,9000,400,'api')`, [ws]);
    const id = await opp({ campaign: "333", key: "formulário" });
    const kinds = async () => (await analyze(db, ws, TZ, NOW)).filter((r) => r.dedupe_key.includes(":333:")).map((r) => r.kind);
    expect(await kinds()).toContain("landing_page");
    await pg.query("update opportunities set attributed_origin = attributed_origin || '{\"form_id\":\"9\"}' where id = $1", [id]);
    expect(await kinds()).not.toContain("landing_page");
  });

  it("libera reserva abandonada para conferência, sem falhar com o gasto real desligado", async () => {
    const connection = await one("insert into connections (workspace_id, provider, external_account_id, display_name) values ($1,'google_ads','acc-funil','Conta') returning id", [ws]);
    const campaign = await one("insert into campaigns (workspace_id, connection_id, channel, name, daily_budget_cents) values ($1,$2,'google_search','C',100) returning id", [ws, connection]);
    const auth = await one("insert into ad_authorizations (workspace_id, connection_id, actions, max_daily_budget_cents, expires_at) values ($1,$2,'{pause}',100,'2099-01-01') returning id", [ws, connection]);
    await pg.query(`insert into ad_budget_reservations (workspace_id, connection_id, campaign_id, authorization_id, approval_id, action, external_id, attempted_at)
      values ($1,$2,$3,$4,gen_random_uuid(),'pause','1','2026-06-30T10:00:00Z')`, [ws, connection, campaign, auth]);
    expect(await queueReconciliations(db, new Set(), NOW, false)).toBe(0);
    expect((await pg.query<{ status: string }>("select status from ad_budget_reservations where workspace_id = $1", [ws])).rows[0].status).toBe("uncertain");
    expect(await queueReconciliations(db, new Set(), NOW, true)).toBe(1);
    expect((await pg.query("select 1 from jobs where kind = 'ads.reconcile'")).rows).toHaveLength(1);
    expect(await queueReconciliations(db, new Set([ws]), NOW, true)).toBe(0);
    vi.restoreAllMocks();
  });
});
