import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { publishViaApi } from "@/modules/marketing/social-adapter";
import { adMetricsOf, approvers, loadLibrary, type Filters } from "@/modules/studio/library";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string, user: string, plain: string, approved: string;
beforeAll(async () => {
  pg = await freshDb(); db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "biblioteca"));
  const insert = async (format: string, license: string | null) => (await pg.query<{ id: string }>(
    "insert into creative_assets (workspace_id,kind,format,body,source,license_note) values ($1,'post',$2,'texto','rules',$3) returning id",
    [ws, format, license])).rows[0].id;
  plain = await insert("1:1", null);
  await insert("9:16", "Ilustração gerada por IA; revisar direitos antes de publicar.");
  approved = await insert("4:5", "Direito de uso confirmado por teste");
  // O gatilho de autoria só deixa aprovar com sessão; aqui grava direto para testar o filtro.
  await pg.query("set session_replication_role = replica");
  await pg.query("update creative_assets set status='approved', approved_by=$2, approved_at=now() where id=$1", [approved, user]);
  await pg.query("set session_replication_role = origin");
});

const ids = async (f: Filters) => (await loadLibrary(db, ws, f, { timezone: "America/Sao_Paulo", page: 1, size: 20 })).map((r) => r.id).sort();

describe("biblioteca do estúdio", () => {
  it("filtra por formato, direitos, aprovador e data", async () => {
    expect(await ids({ format: "4:5" })).toEqual([approved]);
    expect(await ids({ rights: "sem" })).toEqual([plain]);
    expect(await ids({ rights: "confirmado" })).toEqual([approved]);
    expect(await ids({ rights: "revisar" })).toHaveLength(1);
    expect(await ids({ approver: user })).toEqual([approved]);
    expect(await ids({ from: "2000-01-01", to: "2000-12-31" })).toEqual([]);
    expect(await ids({ from: "2000-01-01" })).toHaveLength(3);
    expect(await approvers(db, ws)).toEqual([user]);
  });
  it("sem medição não mostra zero; com medição filtra e soma", async () => {
    expect(await ids({ measured: true })).toEqual([]);
    expect((await adMetricsOf(db, ws, [plain])).get(plain)).toBeUndefined();
    for (const day of ["2027-01-01", "2027-01-02"]) {
      await pg.query("insert into ad_metrics (workspace_id,channel,campaign_external_id,creative_key,day,impressions,clicks,source) values ($1,'instagram','1',$2,$3,10,1,'file')", [ws, plain, day]);
    }
    expect(await ids({ measured: true })).toEqual([plain]);
    expect((await adMetricsOf(db, ws, [plain])).get(plain)).toMatchObject({ days: 2, impressions: 20, clicks: 2 });
  });
});

describe("rede social", () => {
  it("não finge publicar", async () => {
    expect(await publishViaApi("instagram")).toMatchObject({ ok: false, reason: "not_configured" });
  });
});
