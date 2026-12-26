import { createHash } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { encrypt } from "@/lib/crypto";
import { deliveriesFor, loadDelivery } from "@/modules/marketing/deliveries";
import { ensureSocialConnection } from "@/modules/marketing/meta-social";
import { cancel, loadPublications, markPublished, publicationLabel, schedule } from "@/modules/marketing/publications";
import { approveForApi, confirmNotPublished, reconcile, revokeApproval, runDelivery, type Deps } from "@/modules/marketing/social-adapter";
import { addResource, ensureConnector, syncConnector } from "@/modules/connectors/service";
import { approveReplyForApi, checkReply, runReply, type Review } from "@/modules/reputation/google-reviews";
import { approveReply, loadInbox, removeContent, saveReply } from "@/modules/reputation/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));

let pg: PGlite, db: SupabaseClient, ws: string, user: string, briefId: string, assetId: string;
const q = async (sql: string, p: unknown[] = []) => (await pg.query<Record<string, string>>(sql, p)).rows;
const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  // Armazenamento do teste: o mesmo byte que os dublês da Meta baixam.
  Object.assign(db, { storage: { from: () => ({ download: async () => ({ data: new Blob([new Uint8Array([1])]) }) }) } });
  ({ ws, user } = await seedWorkspace(pg, "social"));
  briefId = (await one("insert into creative_briefs (workspace_id,name,objective,audience,channel) values ($1,'Dia das Mães','captar','RH','Facebook') returning id", [ws])).id;
  assetId = (await one("insert into creative_assets (workspace_id,brief_id,kind,version,body,source,status) values ($1,$2,'post',1,'Brindes para a equipe','rules','approved') returning id", [ws, briefId])).id;
}, 60_000);
afterEach(async () => {
  vi.stubEnv("ALLOW_LIVE_SOCIAL", "");
  vi.stubEnv("ALLOW_LIVE_REVIEW_REPLIES", "");
  await pg.exec("delete from social_deliveries; delete from piece_publications; delete from jobs; delete from emergency_stops");
});

// ---------------------------------------------------------------- rede social
/** Meta falsa: registra só o que é público (feed, photos, media_publish). */
function meta(o: { post?: () => Response | Promise<Response>; feed?: unknown[]; container?: () => string; image?: number; created?: () => Promise<unknown> } = {}) {
  const posts: string[] = [];
  const containers: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\//, "");
    if (path === "me/accounts") return reply({ data: [{ id: "pg1", name: "Página", access_token: "token-da-pagina" }] });
    if (path === "ig1/media" && init?.method === "POST") { containers.push(path); await o.created?.(); return reply({ id: "c1" }); }
    if (path === "c1") return reply({ status_code: o.container?.() ?? "FINISHED" });
    if (init?.method === "POST") { posts.push(path); return o.post ? o.post() : reply({ id: "pg1_99" }); }
    if (path === "pg1/feed") return reply({ data: o.feed ?? [] });
    return reply({ permalink_url: "https://www.facebook.com/pg1_99" });
  }) as typeof fetch;
  const deps: Deps = {
    fetch: f,
    storage: { download: async () => new Uint8Array([o.image ?? 1]), upload: async () => {}, remove: async () => {}, signedUrl: async () => "https://arquivo.invalid/a" },
    toJpeg: async () => ({ bytes: new Uint8Array([1]), width: 1080, height: 1080 }),
  };
  deps.sleep = async () => {};
  return { deps, posts, containers };
}

async function connect() {
  const conn = await ensureSocialConnection(db, ws);
  await pg.query("update connections set status='connected', config=$2 where id=$1", [conn.id, JSON.stringify({ pageId: "pg1", pageName: "Página" })]);
  await pg.query("insert into connection_secrets (connection_id,ciphertext) values ($1,$2) on conflict (connection_id) do update set ciphertext=excluded.ciphertext",
    [conn.id, encrypt(JSON.stringify({ access_token: "token-da-pessoa" }))]);
  return conn;
}

async function approved(deps: Deps) {
  vi.stubEnv("ALLOW_LIVE_SOCIAL", "true");
  await connect();
  const made = await schedule(db, ws, user, { assetId, channel: "facebook", at: new Date(Date.now() + 60_000), url: "https://loja.invalid/x" });
  const publicationId = (made as { id: string }).id;
  const res = await approveForApi(db, ws, user, { publicationId, rights: true }, deps);
  expect(res).toHaveProperty("id");
  const id = (res as { id: string }).id;
  return { publicationId, id, job: { workspace_id: ws, payload: { deliveryId: id } } };
}
const state = async (id: string) => (await loadDelivery(db, ws, id))!.state;

describe("publicação por API", () => {
  it("desligada por padrão: não autoriza nem posta", async () => {
    const { deps, posts } = meta();
    await connect();
    const made = await schedule(db, ws, user, { assetId, channel: "facebook", at: new Date(Date.now() + 60_000) });
    expect(await approveForApi(db, ws, user, { publicationId: (made as { id: string }).id, rights: true }, deps)).toHaveProperty("error");
    expect(posts).toEqual([]);
  });

  it("publica uma vez, com ID remoto, e repetir o job não duplica", async () => {
    const { deps, posts } = meta();
    const { publicationId, id, job } = await approved(deps);
    expect((await one("select count(*)::int n from jobs where kind='social.publish'")).n).toBe(1);
    await Promise.all([runDelivery(job, db, deps), runDelivery(job, db, deps)]);
    await runDelivery(job, db, deps);
    expect(posts).toEqual(["pg1/feed"]);
    const { rows } = await loadPublications(db, ws, assetId);
    expect(rows.find((p) => p.id === publicationId)).toMatchObject({ status: "published", published_url: "https://www.facebook.com/pg1_99" });
    expect(publicationLabel(rows[0])).toContain("pela API");
    expect((await loadDelivery(db, ws, id))!.remote_id).toBe("pg1_99");
  });

  it("tempo esgotado vira incerto, não é reenviado e a consulta confirma", async () => {
    const down = meta({ post: () => { throw new Error("timeout"); } });
    const { id, job } = await approved(down.deps);
    await runDelivery(job, db, down.deps);
    await runDelivery(job, db, down.deps);
    expect(down.posts).toHaveLength(1);
    expect(await state(id)).toBe("uncertain");
    const pubId = (await loadDelivery(db, ws, id))!.publication_id!;
    expect(await cancel(db, ws, pubId, "x")).toHaveProperty("error");
    expect(await reconcile(db, ws, id, meta().deps)).toHaveProperty("error");
    expect(await state(id)).toBe("uncertain");
    const d = (await loadDelivery(db, ws, id))!;
    const found = meta({ feed: [{ id: "pg1_7", message: `Brindes para a equipe\n\n${(await one("select tracked_url from piece_publications where id=$1", [d.publication_id])).tracked_url}`, created_time: new Date().toISOString() }] });
    expect(await reconcile(db, ws, id, found.deps)).toEqual({ ok: true });
    expect(found.posts).toEqual([]);
    expect((await loadDelivery(db, ws, id))).toMatchObject({ state: "published", remote_id: "pg1_7" });
  });

  it("5xx é incerto, 4xx é falha, e interrupção no meio do envio não reenvia", async () => {
    const boom = meta({ post: () => reply({ error: { message: "x" } }, 500) });
    let a = await approved(boom.deps);
    await runDelivery(a.job, db, boom.deps);
    expect(await state(a.id)).toBe("uncertain");
    expect(await confirmNotPublished(db, ws, a.id)).toEqual({ ok: true });

    await pg.exec("delete from piece_publications");
    const no = meta({ post: () => reply({ error: { message: "sem permissão" } }, 403) });
    a = await approved(no.deps);
    await runDelivery(a.job, db, no.deps);
    expect(await state(a.id)).toBe("failed");

    await pg.exec("delete from piece_publications");
    const ok = meta();
    a = await approved(ok.deps);
    await pg.query("update social_deliveries set state='sending' where id=$1", [a.id]);
    await runDelivery(a.job, db, ok.deps);
    expect(ok.posts).toEqual([]);
    expect(await state(a.id)).toBe("uncertain");
  });

  it("emergência, revogação, troca de conta, peça alterada e registro manual seguram o envio", async () => {
    const m = meta();
    let a = await approved(m.deps);
    await pg.query("insert into emergency_stops (workspace_id,channels) values ($1,'{integrations}')", [ws]);
    await expect(runDelivery(a.job, db, m.deps)).rejects.toThrow("emergência");
    expect(await state(a.id)).toBe("approved");
    await pg.exec("delete from emergency_stops");
    expect(await revokeApproval(db, ws, a.id)).toEqual({ ok: true });
    await runDelivery(a.job, db, m.deps);

    for (const change of [
      "update connections set config='{\"pageId\":\"outra\"}' where provider='meta_social'",
      `update creative_assets set body='Outro texto' where id='${assetId}'`,
      `update creative_assets set status='rejected' where id='${assetId}'`,
    ]) {
      await pg.exec("delete from piece_publications");
      a = await approved(m.deps);
      await pg.exec(change);
      await runDelivery(a.job, db, m.deps);
      expect(await state(a.id), change).toBe("failed");
      await pg.exec(`update creative_assets set body='Brindes para a equipe', status='approved' where id='${assetId}'`);
    }

    await pg.exec("delete from piece_publications");
    a = await approved(m.deps);
    expect(await markPublished(db, ws, user, a.publicationId, "https://facebook.com/p/1")).toEqual({ ok: true });
    await runDelivery(a.job, db, m.deps);
    expect(m.posts).toEqual([]);
  });
});

describe("Instagram", () => {
  async function instagram(deps: Deps) {
    vi.stubEnv("ALLOW_LIVE_SOCIAL", "true");
    const conn = await connect();
    await pg.query("update connections set config=$2, permissions='{instagram_content_publish}' where id=$1", [conn.id, JSON.stringify({ pageId: "pg1", igUserId: "ig1" })]);
    const image = (await one("insert into creative_assets (workspace_id,brief_id,kind,version,storage_path,source,status) values ($1,$2,'image',1,$3,'upload','approved') returning id", [ws, briefId, `${ws}/studio/a.png`])).id;
    await q("insert into media_reviews (workspace_id,asset_id,storage_path,file_hash,reviewed_by) values ($1,$2,$3,$4,$5)",
      [ws, image, `${ws}/studio/a.png`, createHash("sha256").update(new Uint8Array([1])).digest("hex"), user]);
    const made = await schedule(db, ws, user, { assetId, channel: "instagram", at: new Date(Date.now() + 60_000) });
    const res = await approveForApi(db, ws, user, { publicationId: (made as { id: string }).id, imageAssetId: image, rights: true }, deps);
    expect(res).toHaveProperty("id");
    const id = (res as { id: string }).id;
    return { id, job: { workspace_id: ws, payload: { deliveryId: id } } };
  }

  it("contêiner em processamento volta para a fila, é reaproveitado e publica uma vez", async () => {
    let status = "IN_PROGRESS";
    const m = meta({ container: () => status });
    const a = await instagram(m.deps);
    await expect(runDelivery(a.job, db, m.deps)).rejects.toThrow("processa");
    expect(await state(a.id)).toBe("approved");
    status = "FINISHED";
    await runDelivery(a.job, db, m.deps);
    await runDelivery(a.job, db, m.deps);
    expect(m.containers).toHaveLength(1);
    expect(m.posts).toEqual(["ig1/media_publish"]);
    expect(await state(a.id)).toBe("published");
  });

  it("tempo esgotado na publicação não repete; imagem trocada e emergência seguram", async () => {
    const down = meta({ post: () => { throw new Error("timeout"); } });
    let a = await instagram(down.deps);
    await runDelivery(a.job, db, down.deps);
    await runDelivery(a.job, db, down.deps);
    expect(down.posts).toHaveLength(1);
    expect(await state(a.id)).toBe("uncertain");

    await pg.exec("delete from piece_publications");
    const ok = meta();
    a = await instagram(ok.deps);
    const swapped = meta({ image: 2 });
    await runDelivery(a.job, db, swapped.deps);
    expect(await state(a.id)).toBe("failed");
    expect(swapped.posts).toEqual([]);

    await pg.exec("delete from piece_publications");
    const stop = meta({ created: () => pg.query("insert into emergency_stops (workspace_id,channels) values ($1,'{integrations}')", [ws]) });
    a = await instagram(stop.deps);
    await expect(runDelivery(a.job, db, stop.deps)).rejects.toThrow("emergência");
    expect(stop.posts).toEqual([]);
    expect(await state(a.id)).toBe("approved");
  });
});

// ---------------------------------------------------------------- avaliações
const LOC = "accounts/1/locations/2";
const review = (id: string, at: string, extra: Partial<Review> = {}): Review =>
  ({ name: `${LOC}/reviews/${id}`, reviewId: id, starRating: "TWO", comment: `Pedido atrasado ${id}`, createTime: at, updateTime: at, reviewer: { displayName: "Ana" }, ...extra });

function google(store: { reviews: Review[]; pages?: number; put?: () => Response; state?: string }) {
  const puts: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "oauth2.googleapis.com") return reply({ access_token: "acesso" });
    if (url.hostname === "mybusinessaccountmanagement.googleapis.com") return reply({ accounts: [{ name: "accounts/1" }] });
    if (url.hostname === "mybusinessbusinessinformation.googleapis.com") return reply({ locations: [{ name: "locations/2", title: "Loja" }] });
    if (init?.method === "PUT") {
      puts.push(url.pathname);
      if (store.put) return store.put();
      const comment = JSON.parse(String(init.body)).comment as string;
      const target = store.reviews.find((r) => url.pathname.includes(r.name))!;
      target.reviewReply = { comment, reviewReplyState: store.state ?? "APPROVED" };
      return reply(target.reviewReply);
    }
    const single = store.reviews.find((r) => url.pathname === `/v4/${r.name}`);
    if (single) return reply(single);
    const size = store.pages ? Math.ceil(store.reviews.length / store.pages) : 50;
    const from = Number(url.searchParams.get("pageToken") || 0);
    const sorted = [...store.reviews].sort((a, b) => b.updateTime!.localeCompare(a.updateTime!));
    return reply({ reviews: sorted.slice(from, from + size), ...(from + size < sorted.length ? { nextPageToken: String(from + size) } : {}) });
  }) as typeof fetch;
  return { deps: { fetch: f, client: { clientId: "c", clientSecret: "s" } }, puts };
}

async function business(deps: ReturnType<typeof google>["deps"]) {
  const conn = await ensureConnector(db, ws, "google_business");
  await pg.query("update connections set status='connected' where id=$1", [conn.id]);
  await pg.query("insert into connection_secrets (connection_id,ciphertext) values ($1,$2) on conflict (connection_id) do nothing",
    [conn.id, encrypt(JSON.stringify({ refresh_token: "r" }))]);
  await addResource(db, conn, deps, LOC);
  return conn;
}
const rows = async () => (await loadInbox(db, ws)).rows;

describe("avaliações do Google", () => {
  it("lê todas as páginas sem duplicar, é incremental e não ressuscita o apagado", async () => {
    const store = { reviews: Array.from({ length: 12 }, (_, i) => review(`r${i}`, `2026-11-${String(i + 1).padStart(2, "0")}T10:00:00Z`)), pages: 12 };
    const g = google(store);
    const conn = await business(g.deps);
    await syncConnector(db, conn, g.deps);
    expect(await rows()).toHaveLength(5);
    await syncConnector(db, conn, g.deps);
    await syncConnector(db, conn, g.deps);
    expect(await rows()).toHaveLength(12);
    const gone = (await one("select id from feedback_items where external_ref=$1", [`${LOC}/reviews/r3`])).id;
    await removeContent(db, ws, [gone]);
    store.reviews[3] = review("r3", "2026-12-01T10:00:00Z", { comment: "Voltou" });
    store.reviews[4] = review("r4", "2026-12-02T10:00:00Z", { comment: "Resolvido, obrigado", starRating: "FIVE" });
    store.pages = 1;
    await syncConnector(db, conn, g.deps);
    expect(await rows()).toHaveLength(11);
    expect((await one("select body from feedback_items where id=$1", [gone])).body).toBe("[removido]");
    expect(await one("select rating,entry from feedback_items where external_ref=$1", [`${LOC}/reviews/r4`])).toMatchObject({ rating: 5, entry: "api" });
  });

  async function answer(g: ReturnType<typeof google>, ref: string) {
    const f = (await one("select id from feedback_items where external_ref=$1", [`${LOC}/reviews/${ref}`])).id;
    const made = await saveReply(db, ws, user, f, "Sentimos muito pelo ocorrido. Vamos verificar o que aconteceu.");
    const replyId = (made as { id: string }).id;
    expect(await approveReply(db, ws, user, replyId)).toEqual({ ok: true });
    vi.stubEnv("ALLOW_LIVE_REVIEW_REPLIES", "true");
    const res = await approveReplyForApi(db, ws, user, replyId);
    expect(res).toHaveProperty("id");
    const id = (res as { id: string }).id;
    return { id, replyId, job: { workspace_id: ws, payload: { deliveryId: id } }, g };
  }

  it("responde uma vez; em análise só vira publicada quando o Google confirma", async () => {
    const store = { reviews: [review("a1", "2026-12-10T10:00:00Z")], state: "PENDING" };
    const g = google(store);
    await syncConnector(db, await business(g.deps), g.deps);
    const a = await answer(g, "a1");
    await runReply(a.job, db, g.deps);
    await runReply(a.job, db, g.deps);
    expect(g.puts).toHaveLength(1);
    expect(await state(a.id)).toBe("pending_review");
    expect((await one("select status from feedback_replies where id=$1", [a.replyId])).status).toBe("approved");
    store.reviews[0].reviewReply!.reviewReplyState = "APPROVED";
    expect(await checkReply(db, ws, a.id, g.deps)).toEqual({ ok: true });
    expect(await state(a.id)).toBe("published");
    expect((await one("select status from feedback_replies where id=$1", [a.replyId])).status).toBe("published");
  });

  it("não sobrescreve resposta existente, respeita revogação e não reenvia o incerto", async () => {
    const store = { reviews: [review("b1", "2026-12-11T10:00:00Z")] as Review[], put: undefined as undefined | (() => Response) };
    const g = google(store);
    const conn = await business(g.deps);
    await syncConnector(db, conn, g.deps);
    let a = await answer(g, "b1");
    store.reviews[0].reviewReply = { comment: "Outra resposta" };
    await runReply(a.job, db, g.deps);
    expect(await state(a.id)).toBe("failed");
    delete store.reviews[0].reviewReply;

    a = await answer(g, "b1");
    await pg.query("update connections set status='disabled' where id=$1", [conn.id]);
    await runReply(a.job, db, g.deps);
    expect(await state(a.id)).toBe("failed");
    expect(g.puts).toEqual([]);
    await pg.query("update connections set status='connected' where id=$1", [conn.id]);

    store.put = () => reply({ error: { message: "x" } }, 503);
    a = await answer(g, "b1");
    await runReply(a.job, db, g.deps);
    await runReply(a.job, db, g.deps);
    expect(g.puts).toHaveLength(1);
    expect(await state(a.id)).toBe("uncertain");
    expect((await deliveriesFor(db, ws, "reply_id", [a.replyId])).available).toBe(true);
  });
});

describe("sem a migração 0060", () => {
  it("as telas seguem no manual", async () => {
    await pg.exec("drop table social_deliveries");
    const made = await schedule(db, ws, user, { assetId, channel: "facebook", at: new Date(Date.now() + 60_000) });
    await expect(loadPublications(db, ws, assetId)).resolves.toMatchObject({ available: true, apiAvailable: false });
    expect(await cancel(db, ws, (made as { id: string }).id, "x")).toEqual({ ok: true });
    await pg.exec("create table social_deliveries (id uuid)");
  });
});
