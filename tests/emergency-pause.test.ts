/**
 * Pausa das campanhas no ar durante a parada de emergência de anúncios.
 * Passa pelo adaptador real da Meta (fetch falso), para a trava de escrita da parada não ser contornada por um falso.
 */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { json } from "@/modules/ads/http";
import { pauseLiveCampaigns, pauseStatus } from "@/modules/ads/emergency-pause";
import { requestAdChange, executeAdChange } from "@/modules/ads/executor";
import { guardedFetch } from "@/modules/maintenance/emergency";
import { applyEmergency } from "@/modules/maintenance/resume";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

vi.mock("@/modules/ads/connections", async (original) => ({
  ...await original<typeof import("@/modules/ads/connections")>(), metaToken: async () => "m",
}));

const TZ = "America/Sao_Paulo";
let pg: PGlite, db: SupabaseClient, n = 0;
beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); });

const id = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;
const rows = async <T = Record<string, string>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

/** Cliente com a sessão do proprietário: RLS e auth.uid() valem como na tela. */
function session(user: string): SupabaseClient {
  return {
    rpc: (name: string, args: Record<string, unknown>) => asUser(pg, user, async () => await db.rpc(name, args)),
    from: (table: string) => ({
      insert: (row: object) => ({ select: (cols: string) => ({ single: () =>
        asUser(pg, user, async () => await db.from(table).insert(row).select(cols).single()) }) }),
    }),
  } as unknown as SupabaseClient;
}

/** Meta falsa: estado por ID externo. */
function meta(initial: Record<string, "ACTIVE" | "PAUSED">) {
  const state = { ...initial };
  const account = { id: "" };
  const o = { readDown: new Set<string>(), writeTimeout: new Set<string>(), refuse: new Set<string>() };
  const writes: string[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const parts = url.pathname.split("/").filter(Boolean);
    const ext = parts.at(-1) === "adsets" ? parts.at(-2)! : parts.at(-1)!;
    if (init?.method === "POST") {
      writes.push(ext);
      if (o.refuse.has(ext)) return new Response(JSON.stringify({ error: { message: "sem permissão" } }), { status: 403 });
      if (o.writeTimeout.has(ext)) { o.readDown.add(ext); throw new Error("tempo esgotado"); }
      state[ext] = new URLSearchParams(String(init.body)).get("status") as "PAUSED";
      return new Response(JSON.stringify({ success: true }));
    }
    if (o.readDown.has(ext)) throw new Error("fora do ar");
    if (parts.at(-1) === "adsets") return new Response(JSON.stringify({ data: [] }));
    return new Response(JSON.stringify({ account_id: account.id, status: state[ext], daily_budget: "2000" }));
  }) as unknown as typeof globalThis.fetch;
  return { fetch, state, writes, account, ...o };
}

/** Operação com campanhas publicadas (localmente "paused", como o Radar as cria) e parada de anúncios ligada. */
async function scene(remote: ("ACTIVE" | "PAUSED")[], stop = true) {
  const k = ++n;
  const { ws, user } = await seedWorkspace(pg, `parada${k}`);
  const conn = await id("insert into connections (workspace_id, provider, external_account_id, display_name, status, config) values ($1,'instagram_ads',$2,'Conta','connected','{\"currency\":\"BRL\"}')", [ws, `9${k}`]);
  const ext = remote.map((_, i) => `${k}00${i}`);
  const campaigns: string[] = [];
  for (const [i, e] of ext.entries()) {
    campaigns.push(await id("insert into campaigns (workspace_id, channel, name, connection_id, daily_budget_cents, external_id, status) values ($1,'instagram',$2,$3,2000,$4,'paused')", [ws, `C${i}`, conn, e]));
  }
  const platform = meta(Object.fromEntries(ext.map((e, i) => [e, remote[i]])));
  platform.account.id = `9${k}`;
  const owner = session(user);
  if (stop) await applyEmergency(db, db, ws, { channels: ["ads"], userId: user });
  const run = (extra: { liveAds?: boolean } = {}) =>
    pauseLiveCampaigns(owner, db, ws, user, { timeZone: TZ, liveAds: true, fetch: platform.fetch, ...extra });
  return { ws, user, conn, campaigns, ext, platform, owner, run };
}

describe("pausar campanhas no ar durante a parada", () => {
  it("pausa e confere todas, mesmo marcadas como pausadas no Radar e na mesma conta", async () => {
    const s = await scene(["ACTIVE", "ACTIVE", "ACTIVE"]);
    const result = await s.run();
    expect(result.map((r) => r.state)).toEqual(["paused", "paused", "paused"]);
    expect(Object.values(s.platform.state)).toEqual(["PAUSED", "PAUSED", "PAUSED"]);
    expect((await pauseStatus(db, s.ws)).map((r) => r.state)).toEqual(["paused", "paused", "paused"]);
    // Cada envio passou por autorização só de pausa, aprovação consumida e reserva.
    expect(await rows("select actions from ad_authorizations where workspace_id=$1", [s.ws])).toEqual(Array(3).fill({ actions: ["pause"] }));
    expect((await rows("select status from approvals where workspace_id=$1", [s.ws])).map((a) => a.status)).toEqual(["used", "used", "used"]);
    expect((await rows("select status from ad_budget_reservations where workspace_id=$1", [s.ws])).map((a) => a.status)).toEqual(["applied", "applied", "applied"]);
  });

  it("repetir não envia de novo; retomar a parada não reativa nada", async () => {
    const s = await scene(["ACTIVE"]);
    await s.run();
    expect((await s.run())[0].state).toBe("paused");
    expect(s.platform.writes).toHaveLength(1);
    await applyEmergency(db, db, s.ws, { channels: [], userId: s.user });
    expect(s.platform.writes).toHaveLength(1);
    expect(s.platform.state[s.ext[0]]).toBe("PAUSED");
  });

  it("falha em uma não impede as outras e vem com motivo e o que fazer", async () => {
    const s = await scene(["ACTIVE", "ACTIVE", "ACTIVE"]);
    s.platform.readDown.add(s.ext[0]);
    s.platform.refuse.add(s.ext[1]);
    const result = await s.run();
    expect(result.map((r) => r.state)).toEqual(["failed", "failed", "paused"]);
    expect(result[0].detail).toContain("fora do ar");
    expect(result[1].detail).toContain("sem permissão");
    expect((await pauseStatus(db, s.ws)).map((r) => r.state)).toEqual(["failed", "failed", "paused"]);
  });

  it("envio sem confirmação fica incerto, não é reenviado e é resolvido pela leitura", async () => {
    const s = await scene(["ACTIVE"]);
    s.platform.writeTimeout.add(s.ext[0]);
    expect((await s.run())[0].state).toBe("uncertain");
    s.platform.writeTimeout.clear();
    expect((await s.run())[0].state).toBe("uncertain");
    expect(s.platform.writes).toHaveLength(1);
    expect((await pauseStatus(db, s.ws))[0].state).toBe("uncertain");
    s.platform.readDown.clear();
    s.platform.state[s.ext[0]] = "PAUSED";
    expect((await s.run())[0].state).toBe("paused");
    expect(s.platform.writes).toHaveLength(1);
  });

  it("sem ALLOW_LIVE_ADS nada é lido nem enviado", async () => {
    const s = await scene(["ACTIVE"]);
    const [r] = await s.run({ liveAds: false });
    expect(r.state).toBe("failed");
    expect(r.detail).toContain("ALLOW_LIVE_ADS");
    expect(s.platform.fetch).not.toHaveBeenCalled();
  });

  it("só com a parada de anúncios ligada", async () => {
    const s = await scene(["ACTIVE"], false);
    await expect(s.run()).rejects.toThrow("parada");
    expect(s.platform.fetch).not.toHaveBeenCalled();
  });

  it("quem não é proprietário não autoriza a pausa", async () => {
    const s = await scene(["ACTIVE"]);
    const other = await scene(["ACTIVE"]);
    const [r] = await pauseLiveCampaigns(other.owner, db, s.ws, other.user, { timeZone: TZ, liveAds: true, fetch: s.platform.fetch });
    expect(r.state).toBe("failed");
    expect(s.platform.writes).toEqual([]);
  });

  it("o histórico de uma pausa confirmada não esconde reativação posterior", async () => {
    const s = await scene(["ACTIVE"]);
    await s.run();
    const auth = await id("insert into ad_authorizations (workspace_id, connection_id, actions, max_daily_budget_cents, max_changes_per_day, expires_at, created_by) values ($1,$2,'{resume}',5000,9,now() + interval '1 day',$3)", [s.ws, s.conn, s.user]);
    await applyEmergency(db, db, s.ws, { channels: [], userId: s.user });
    const change = { authorizationId: auth, campaignId: s.campaigns[0], action: "resume" as const, newDailyBudgetCents: null };
    const request = await requestAdChange(db, s.ws, change, TZ);
    await pg.query("update approvals set status='approved' where id=$1", [request.approvalId]);
    await executeAdChange(db, s.ws, request.approvalId!, change, { timeZone: TZ, liveAds: true, fetch: s.platform.fetch });
    await applyEmergency(db, db, s.ws, { channels: ["ads"], userId: s.user });
    const [r] = await pauseStatus(db, s.ws);
    expect(r.state).toBe("none");
  });

  /** Pausa pelo caminho comum (tela de autorizações), sem o registro desta tela. */
  async function manualPause(s: Awaited<ReturnType<typeof scene>>) {
    const auth = await id("insert into ad_authorizations (workspace_id, connection_id, actions, max_daily_budget_cents, max_changes_per_day, expires_at, created_by) values ($1,$2,'{pause}',5000,9,now() + interval '1 day',$3)", [s.ws, s.conn, s.user]);
    const change = { authorizationId: auth, campaignId: s.campaigns[0], action: "pause" as const, newDailyBudgetCents: null };
    const request = await requestAdChange(db, s.ws, change, TZ);
    await pg.query("update approvals set status='approved' where id=$1", [request.approvalId]);
    return executeAdChange(db, s.ws, request.approvalId!, change, { timeZone: TZ, liveAds: true, fetch: s.platform.fetch });
  }

  it("envio sem registro na tela aparece como incerto e depois como o que foi conferido", async () => {
    const s = await scene(["ACTIVE"]);
    s.platform.writeTimeout.add(s.ext[0]);
    expect((await manualPause(s)).status).toBe("uncertain");
    expect((await pauseStatus(db, s.ws))[0].state).toBe("uncertain");
  });

  it("pausa confirmada por outra tela substitui a falha anterior", async () => {
    const s = await scene(["ACTIVE"]);
    s.platform.refuse.add(s.ext[0]);
    expect((await s.run())[0].state).toBe("failed");
    s.platform.refuse.clear();
    expect((await manualPause(s)).status).toBe("applied");
    expect((await pauseStatus(db, s.ws))[0].state).toBe("paused");
  });

  it("a parada continua recusando verba e reativação", async () => {
    const s = await scene(["ACTIVE"]);
    const g = guardedFetch(db, s.ws, "ads", s.platform.fetch);
    await expect(json(g, "https://graph.facebook.com/v1/1", { method: "POST" })).rejects.toMatchObject({ status: 423 });
  });
});
