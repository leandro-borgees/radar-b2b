/** R38-03: espelho somente leitura das campanhas criadas fora do Radar. Meta de mentira. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { saveSecret } from "@/modules/ads/connections";
import { syncExternalCampaigns } from "@/modules/ads/external";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
let pg: PGlite, db: SupabaseClient, ws: string, conn: string;
beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws } = await seedWorkspace(pg, "ext"));
  conn = (await pg.query<{ id: string }>(`insert into connections (workspace_id,provider,external_account_id,display_name,status,config)
    values ($1,'instagram_ads','123','Conta','connected','{"currency":"BRL"}') returning id`, [ws])).rows[0].id;
  await saveSecret(db, conn, { access_token: "t" });
}, 60_000);

const calls: string[] = [];
const meta = (pages: Record<string, unknown>[][], endless = false) => (async (input: string | URL | Request, init?: RequestInit) => {
  calls.push(init?.method ?? "GET");
  const at = Number(new URL(String(input)).searchParams.get("after") ?? 0);
  const next = endless || at + 1 < pages.length;
  return new Response(JSON.stringify({ data: pages[at] ?? [], paging: next ? { next: "x", cursors: { after: String(at + 1) } } : {} }));
}) as typeof fetch;
const campaign = (id: string, status = "ACTIVE", budget = "1000") => ({ id, name: `C${id}`, status, daily_budget: budget });
const rows = async () => (await pg.query<{ external_id: string; status: string; removed_at: string | null; currency: string }>(
  "select * from ad_external_campaigns order by external_id")).rows;

describe("campanhas externas", () => {
  it("pagina, grava sem duplicar, registra mudança e remoção só com lista completa", async () => {
    expect(await syncExternalCampaigns(db, ws, conn, meta([[campaign("1")], [campaign("2")]]))).toMatchObject({ added: 2, changed: 0, removed: 0 });
    expect(await syncExternalCampaigns(db, ws, conn, meta([[campaign("1", "PAUSED")], [campaign("2")]]))).toMatchObject({ added: 0, changed: 1 });
    expect(await syncExternalCampaigns(db, ws, conn, meta([[campaign("1", "PAUSED")]], true))).toMatchObject({ removed: 0, complete: false });
    expect(await syncExternalCampaigns(db, ws, conn, meta([[campaign("1", "PAUSED")]]))).toMatchObject({ removed: 1, complete: true });
    expect(await rows()).toMatchObject([{ external_id: "1", status: "pausada", currency: "BRL", removed_at: null }, { external_id: "2" }]);
    expect((await rows())[1].removed_at).not.toBeNull();
    expect(calls.every((m) => m === "GET")).toBe(true);
    expect((await pg.query("select 1 from campaigns")).rows).toHaveLength(0);
  });

  it("sem a 0062, não consulta a plataforma nem falha", async () => {
    await pg.exec("drop table ad_external_campaigns");
    calls.length = 0;
    expect(await syncExternalCampaigns(db, ws, conn, meta([[campaign("1")]]))).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
