/**
 * Q22-04: mudanças simultâneas em anúncios não podem, juntas, passar dos limites autorizados.
 * O PGlite tem uma conexão só: prova a intercalação das chamadas, não concorrência entre conexões reais.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AdAdapter } from "@/modules/ads/adapter";
import { executeAdChange, monthCapEntry, reconcileAdChange, requestAdChange, type Change } from "@/modules/ads/executor";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const TZ = "America/Sao_Paulo";
let pg: PGlite;
let db: SupabaseClient;
let n = 0;

beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); });

const one = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows[0];
const id = async (sql: string, p: unknown[]) => (await one<{ id: string }>(`${sql} returning id`, p)).id;

/** Conta com duas campanhas de R$ 20 e uma autorização (ou duas) para a conta inteira. */
async function scene(o: { max?: number; perDay?: number; actions?: string[]; auths?: number } = {}) {
  const slug = `conc${++n}`;
  const { ws, user } = await seedWorkspace(pg, slug);
  const conn = await id("insert into connections (workspace_id, provider, external_account_id, display_name, status) values ($1,'google_ads',$2,'Conta','connected')", [ws, slug]);
  const campaigns: string[] = [];
  for (const i of [1, 2]) {
    campaigns.push(await id("insert into campaigns (workspace_id, channel, name, connection_id, daily_budget_cents, external_id, status) values ($1,'google_search',$2,$3,2000,$4,'paused')",
      [ws, `C${i}`, conn, `${n}${i}`]));
  }
  const auths: string[] = [];
  for (let i = 0; i < (o.auths ?? 1); i++) {
    auths.push(await id(`insert into ad_authorizations (workspace_id, connection_id, actions, max_daily_budget_cents, max_changes_per_day, expires_at, created_by)
      values ($1,$2,$3,$4,$5,now() + interval '1 day',$6)`,
    [ws, conn, o.actions ?? ["set_budget", "pause"], o.max ?? 7000, o.perDay ?? 10, user]));
  }
  const change = (campaign: number, cents: number | null, auth = 0, action: Change["action"] = "set_budget"): Change =>
    ({ authorizationId: auths[auth], campaignId: campaigns[campaign], action, newDailyBudgetCents: cents });
  const approve = async (c: Change) => {
    const r = await requestAdChange(db, ws, c, TZ);
    expect(r.blockers).toEqual([]);
    await pg.query("update approvals set status = 'approved' where id = $1", [r.approvalId]);
    return { approvalId: r.approvalId!, change: c };
  };
  const run = (a: { approvalId: string; change: Change }, adapter: AdAdapter, client = db) =>
    executeAdChange(client, ws, a.approvalId, a.change, { timeZone: TZ, liveAds: true, adapter });
  return { ws, user, conn, campaigns, auths, change, approve, run };
}

/** Plataforma falsa. `gate` segura a leitura até duas chamadas chegarem (ou 200 ms). */
function platform(o: { gate?: boolean; onRead?: () => Promise<void>; write?: () => Promise<void> } = {}) {
  const budgets = new Map<string, number>();
  let arrived = 0, open = () => {};
  const both = new Promise<void>((r) => { open = r; });
  const state = { down: false, budgets };
  const read = vi.fn<AdAdapter["read"]>(async (t) => {
    if (o.gate) {
      if (++arrived === 2) open();
      await Promise.race([both, new Promise((r) => setTimeout(r, 200))]);
    }
    await o.onRead?.();
    if (state.down) throw new Error("fora do ar");
    return { status: "paused", budgetCents: budgets.get(t.externalId) ?? 2000, blockers: [] };
  });
  const write = vi.fn<AdAdapter["write"]>(async (t, d) => {
    if (o.write) return o.write();
    budgets.set(t.externalId, d.newDailyBudgetCents!);
  });
  return { read, write, state };
}

const totalBudget = async (ws: string) =>
  Number((await one<{ v: string }>("select sum(daily_budget_cents) as v from campaigns where workspace_id = $1", [ws])).v);

describe("aprovações independentes executadas ao mesmo tempo", () => {
  it("duas campanhas não somam acima do limite da conta", async () => {
    const s = await scene();
    const a = await s.approve(s.change(0, 4000)), b = await s.approve(s.change(1, 4000));
    const p = platform({ gate: true });
    const results = await Promise.all([s.run(a, p), s.run(b, p)]);
    expect(results.map((r) => r.status).sort()).toEqual(["applied", "blocked"]);
    expect(p.write).toHaveBeenCalledTimes(1);
    expect(await totalBudget(s.ws)).toBeLessThanOrEqual(7000);
  });

  it("duas autorizações da mesma conta também são serializadas", async () => {
    const s = await scene({ auths: 2 });
    const a = await s.approve(s.change(0, 4000, 0)), b = await s.approve(s.change(1, 4000, 1));
    const p = platform({ gate: true });
    await Promise.all([s.run(a, p), s.run(b, p)]);
    expect(p.write).toHaveBeenCalledTimes(1);
    expect(await totalBudget(s.ws)).toBeLessThanOrEqual(7000);
  });

  it("limite de mudanças por dia vale sob concorrência", async () => {
    const s = await scene({ perDay: 1 });
    const a = await s.approve(s.change(0, 2500)), b = await s.approve(s.change(1, 2500));
    const p = platform({ gate: true });
    await Promise.all([s.run(a, p), s.run(b, p)]);
    expect(p.write).toHaveBeenCalledTimes(1);
  });

  it("teto mensal vale sob concorrência", async () => {
    // Cabe um aumento para R$ 40 (R$ 60/dia), não os dois (R$ 80/dia), em qualquer mês.
    const days = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 0)).getUTCDate();
    const s = await scene({ max: 100_000, actions: ["set_budget", monthCapEntry(6000 * days)] });
    const a = await s.approve(s.change(0, 4000)), b = await s.approve(s.change(1, 4000));
    const p = platform({ gate: true });
    await Promise.all([s.run(a, p), s.run(b, p)]);
    expect(p.write).toHaveBeenCalledTimes(1);
  });
});

const status = async (approvalId: string) => (await one<{ status: string }>("select status from approvals where id = $1", [approvalId])).status;
const reservations = async (ws: string) =>
  (await pg.query<{ id: string; status: string }>("select id, status from ad_budget_reservations where workspace_id = $1 order by created_at", [ws])).rows;
const timeout = async () => { throw new Error("tempo esgotado"); };

describe("revogação, métricas e reserva", () => {
  it("revogação depois da aprovação, ou durante a leitura remota, não envia", async () => {
    const s = await scene();
    const a = await s.approve(s.change(0, 3000));
    const revoke = () => pg.query("update ad_authorizations set revoked_at = now() where id = $1", [s.auths[0]]).then(() => {});
    const p = platform({ onRead: revoke });
    const during = await s.run(a, p);
    expect([during.status, during.blockers.join()]).toEqual(["blocked", "Autorização revogada."]);
    expect((await s.run(a, platform())).blockers.join()).toContain("revogada");
    expect(p.write).not.toHaveBeenCalled();
    expect(await status(a.approvalId)).toBe("approved");
    expect(await reservations(s.ws)).toEqual([]);
  });

  it("dia importado antes de terminar não conta como gasto encerrado", async () => {
    const now = new Date("2030-06-11T15:00:00Z"); // 30 dias, 10 encerrados
    const s = await scene({ max: 100_000, actions: ["set_budget", monthCapEntry(110_000)] });
    await pg.query("update ad_authorizations set expires_at = '2031-01-01' where id = $1", [s.auths[0]]);
    for (const ext of (await pg.query<{ external_id: string }>("select external_id from campaigns where workspace_id = $1", [s.ws])).rows) {
      await pg.query(`insert into ad_metrics (workspace_id, channel, campaign_external_id, day, cost_cents, source)
        select $1, 'google_search', $2, d, 0, 'api' from generate_series(date '2030-06-01', date '2030-06-10', '1 day') d`, [s.ws, ext.external_id]);
    }
    // 20 dias x R$ 50 = R$ 1.000 de projeção: cabe com os dias completos.
    const request = () => requestAdChange(db, s.ws, s.change(0, 3000), TZ, now);
    const stamp = (at: string) => pg.exec(`alter table ad_metrics disable trigger stamp_ad_metrics;
      update ad_metrics set imported_at = ${at} where workspace_id = '${s.ws}';
      alter table ad_metrics enable trigger stamp_ad_metrics;`);
    await stamp("'2030-06-11T12:00:00Z'");
    expect((await request()).blockers).toEqual([]);
    // Importado no próprio dia (ou sem data): os dias voltam a valer a verba cheia.
    await stamp("day + time '12:00'");
    expect((await request()).blockers.join()).toContain("teto mensal");
    await stamp("null");
    expect((await request()).blockers.join()).toContain("teto mensal");
  });

  it("tempo esgotado retém a conta, não reenvia e só a leitura reconcilia", async () => {
    const s = await scene({ max: 20_000 });
    const a = await s.approve(s.change(0, 4000)), b = await s.approve(s.change(1, 3000));
    const p = platform({ write: timeout });
    expect((await s.run(a, p)).status).toBe("uncertain");
    expect((await s.run(a, p)).status).toBe("blocked");
    expect((await s.run(b, p)).blockers.join()).toContain("sem resultado confirmado");
    expect(p.write).toHaveBeenCalledTimes(1);
    const [held] = await reservations(s.ws);
    expect(held.status).toBe("uncertain");

    // Ainda no prazo: verba antiga não prova que o envio não vai chegar.
    expect(await reconcileAdChange(db, s.ws, held.id, { adapter: p, liveAds: true })).toBe("uncertain");
    // Passado o prazo, a leitura encerra como não aplicada e a conta é liberada.
    const later = new Date(Date.now() + 16 * 60_000);
    expect(await reconcileAdChange(db, s.ws, held.id, { adapter: p, liveAds: true, now: later })).toBe("failed");
    expect(p.write).toHaveBeenCalledTimes(1);
    expect((await s.run(b, platform())).status).toBe("applied");
    // Conferência atrasada de uma reserva já encerrada não grava nada na campanha.
    const late = await db.rpc("settle_uncertain_ad_change", {
      p_ws: s.ws, p_id: held.id, p_status: "failed", p_budget: 1, p_campaign_status: "active",
    });
    expect(late.data).toBe(false);
    expect(await totalBudget(s.ws)).toBe(5000);
  });

  it("mudança que chegou atrasada é reconciliada como aplicada antes da próxima", async () => {
    const s = await scene();
    const a = await s.approve(s.change(0, 4000)), b = await s.approve(s.change(1, 4000));
    const p = platform({ write: timeout });
    await s.run(a, p);
    p.state.budgets.set(`${n}1`, 4000);
    const second = await s.run(b, p);
    // A primeira conta no limite: 4000 + 4000 passa de 7000.
    expect([second.status, second.blockers.join()]).toEqual(["blocked", "Verba acima do limite autorizado."]);
    expect((await reservations(s.ws)).map((r) => r.status)).toEqual(["applied"]);
    expect(p.write).toHaveBeenCalledTimes(1);
  });

  it("pausar continua liberado com mudança incerta", async () => {
    const s = await scene();
    const a = await s.approve(s.change(0, 3000)), b = await s.approve(s.change(1, null, 0, "pause"));
    await s.run(a, platform({ write: timeout }));
    expect((await s.run(b, platform())).status).toBe("applied");
  });

  it("reserva abandonada com envio tentado vira incerta, nunca é liberada pelo tempo", async () => {
    const s = await scene();
    const a = await s.approve(s.change(0, 3000));
    await pg.query(`insert into ad_budget_reservations (workspace_id, connection_id, authorization_id, campaign_id, approval_id, action, external_id, new_daily_budget_cents, attempted_at, created_at)
      values ($1,$2,$3,$4,gen_random_uuid(),'set_budget',$5,4000,now() - interval '1 hour',now() - interval '1 hour')`,
    [s.ws, s.conn, s.auths[0], s.campaigns[1], `${n}2`]);
    const p = platform();
    p.state.down = true;
    expect((await s.run(a, p)).status).toBe("blocked");
    expect((await reservations(s.ws)).map((r) => r.status)).toEqual(["uncertain"]);
    expect(p.write).not.toHaveBeenCalled();
  });

  it("sem a tabela de reserva nada é enviado e a aprovação continua válida", async () => {
    const s = await scene();
    const a = await s.approve(s.change(0, 3000));
    const missing = { rpc: db.rpc.bind(db), from: (t: string) =>
      db.from(t === "ad_budget_reservations" ? "tabela_inexistente" : t) } as unknown as SupabaseClient;
    const p = platform();
    const r = await s.run(a, p, missing);
    expect([r.status, r.blockers.join()]).toEqual(["blocked", expect.stringContaining("0027")]);
    expect(p.write).not.toHaveBeenCalled();
    expect(await status(a.approvalId)).toBe("approved");
  });
});
