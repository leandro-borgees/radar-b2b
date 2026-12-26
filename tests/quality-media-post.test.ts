import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { MEDIA_CHECKS, mediaState, recordMediaReview } from "@/modules/quality/media";
import { preflightPiece } from "@/modules/quality/piece";
import { reviewPostCheck, runPostChecks } from "@/modules/quality/post-execution";
import type { AssetRow } from "@/modules/studio/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string, user: string;
const files = new Map<string, string>();
const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(sql, p)).rows[0].id;
const count = async (sql: string) => (await pg.query<{ n: number }>(sql)).rows[0].n;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  Object.assign(db, { storage: { from: () => ({ download: async (path: string) => ({ data: new Blob([files.get(path) ?? "original"]) }) }) } });
  ({ ws, user } = await seedWorkspace(pg, "pos"));
}, 60_000);

describe("revisão de imagem e vídeo", () => {
  it("peça aprovada só sai com conferência completa daquele arquivo", async () => {
    const id = await one("insert into creative_assets (workspace_id,kind,version,storage_path,source,status) values ($1,'image',1,$2,'upload','approved') returning id",
      [ws, `${ws}/studio/a.png`]);
    const asset = { id, kind: "image", storage_path: `${ws}/studio/a.png`, status: "approved", body: null } as AssetRow;
    expect(await preflightPiece(db, ws, asset)).toMatchObject({ allowed: false });
    expect(await preflightPiece(db, ws, { ...asset, status: "in_review" })).toMatchObject({ allowed: true });
    expect(await recordMediaReview(db, ws, asset, user, ["rights"])).toHaveProperty("error");
    expect(await recordMediaReview(db, ws, asset, user, Object.keys(MEDIA_CHECKS))).toEqual({ ok: true });
    expect(await preflightPiece(db, ws, asset)).toMatchObject({ allowed: true });
    // Mesmo caminho, outro conteúdo: a revisão deixa de valer até nova conferência.
    files.set(asset.storage_path!, "trocado");
    expect(await preflightPiece(db, ws, asset)).toMatchObject({ allowed: false });
    expect(await recordMediaReview(db, ws, asset, user, Object.keys(MEDIA_CHECKS))).toEqual({ ok: true });
    expect(await preflightPiece(db, ws, asset)).toMatchObject({ allowed: true });
    // Outro arquivo na mesma peça não herda a revisão.
    expect(await mediaState(db, ws, { ...asset, storage_path: `${ws}/studio/b.png` })).toBe("pending");
  });
});

describe("depois da execução", () => {
  it("acha efeito incerto e falha, sem texto nem contato, e respeita falso positivo", async () => {
    const contact = await one("insert into contacts (workspace_id,name,source) values ($1,'Maria Segredo','manual') returning id", [ws]);
    const conversation = await one("insert into conversations (workspace_id,contact_id,phone) values ($1,$2,'5511922220000') returning id", [ws, contact]);
    const message = (key: string, status: string) => one(`insert into messages (workspace_id,conversation_id,direction,body,status,idempotency_key,created_at)
      values ($1,$2,'out','texto sigiloso',$3,$4, now() - interval '2 hours') returning id`, [ws, conversation, status, key]);
    await message("cadence:1", "queued");
    await message("cadence:2", "sent");
    await message("cadence:3", "sent");
    await pg.query("insert into jobs (workspace_id,kind,status,last_error) values ($1,'social.publish','failed','erro de maria@x.com')", [ws]);
    expect(await runPostChecks(db, ws)).toBe(3);
    expect(await runPostChecks(db, ws)).toBe(0);
    const rows = (await pg.query<{ id: string; rule: string; process: string }>("select * from post_checks order by rule")).rows;
    expect(rows.map((r) => r.rule)).toEqual(["envio_incerto", "envio_repetido", "tarefa_falhou"]);
    expect(rows[0].process).toBe("cadence");
    expect(JSON.stringify(rows)).not.toMatch(/sigiloso|Segredo|maria@/);
    expect(await count("select count(*)::int n from tasks where dedupe_key like 'post:%'")).toBe(3);
    expect(await reviewPostCheck(db, ws, rows[1].id, user, "false_positive")).toBe(true);
    expect(await reviewPostCheck(db, ws, rows[1].id, user, "resolved")).toBe(false);
    expect(await runPostChecks(db, ws)).toBe(0);
  });

  it("tarefa de agente que falhou é atribuída ao agente e à Skill; e-mail incerto entra", async () => {
    const other = await seedWorkspace(pg, "atrib");
    const task = await one("insert into agent_tasks (workspace_id,agent,kind,title,status) values ($1,'research','pesquisa','Pesquisar','failed') returning id", [other.ws]);
    const skill = await one("insert into skills (workspace_id,slug) values ($1,'s-teste') returning id", [other.ws]);
    const version = await one("insert into skill_versions (workspace_id,skill_id,number,content,content_hash) values ($1,$2,1,'{}','h') returning id", [other.ws, skill]);
    await pg.query("insert into skill_runs (workspace_id,skill_id,version_id,task_id,status) values ($1,$2,$3,$4,'failed')", [other.ws, skill, version, task]);
    const stage = await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'n',1,'open') returning id", [other.ws]);
    const opp = await one("insert into opportunities (workspace_id,title,stage_id,signal,signal_reason) values ($1,'o',$2,'quote_received','t') returning id", [other.ws, stage]);
    await pg.query(`insert into outreach_messages (workspace_id,opportunity_id,channel,body,status,context,occurred_at)
      values ($1,$2,'email','corpo','failed','{"delivery":"uncertain"}', now())`, [other.ws, opp]);
    expect(await runPostChecks(db, other.ws)).toBe(2);
    const rows = (await pg.query<Record<string, string>>("select * from post_checks where workspace_id=$1 order by rule", [other.ws])).rows;
    expect(rows[0]).toMatchObject({ rule: "envio_incerto", subject_type: "email" });
    expect(rows[1]).toMatchObject({ rule: "tarefa_falhou", subject_type: "task", agent: "research", skill_id: skill, process: "pesquisa" });
  });

  it("sem a migração não faz nada e a peça segue a aprovação", async () => {
    await pg.exec("drop table post_checks; drop table media_reviews");
    expect(await runPostChecks(db, ws)).toBeNull();
    expect(await mediaState(db, ws, { id: crypto.randomUUID(), kind: "image", storage_path: "x" })).toBe("unavailable");
  });
});
