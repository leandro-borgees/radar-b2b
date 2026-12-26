import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  contentOf, experimentsOf, landingResults, listVersions, liveLanding, publish, recordLandingEvent, resolveArm, saveDraft,
  startExperiment, unpublish, anonymizeLandingEvents, approveVersion,
} from "@/modules/site/landing";
import { allocate, conclude } from "@/modules/site/variant";
import { submitQuote } from "@/modules/site/submit";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const visitorFor = (experiment: string, arm: "a" | "b") => {
  for (;;) {
    const v = crypto.randomUUID();
    if (allocate(v, experiment, 50) === arm) return v;
  }
};

describe("alocação e conclusão", () => {
  it("é estável e não decide sem amostra, janela e separação", () => {
    const v = crypto.randomUUID();
    expect(new Set(Array.from({ length: 5 }, () => allocate(v, "exp", 50))).size).toBe(1);
    expect(allocate("forjado", "exp", 90)).toBe("a");
    const rules = { minSample: 100, minDays: 7, days: 10 };
    const arm = (views: number, leads: number) => ({ views, leads, orders: 0 });
    expect(conclude(arm(99, 1), arm(500, 90), rules).winner).toBeNull();
    expect(conclude(arm(500, 10), arm(500, 90), { ...rules, days: 2 }).winner).toBeNull();
    expect(conclude(arm(200, 10), arm(200, 14), rules).winner).toBeNull();
    expect(conclude(arm(500, 10), arm(500, 90), rules).winner).toBe("b");
  });
});

describe("versões, publicação e medição", () => {
  let pg: PGlite, db: SupabaseClient, ws: string, user: string, pageId: string;
  const page = async () => (await pg.query<Parameters<typeof contentOf>[0]>("select * from landing_pages where id = $1", [pageId])).rows[0];
  /** Rascunho já aprovado: a etapa em si é testada em landing-aprovacao.test.ts. */
  const draft = async (title: string) => {
    const id = (await saveDraft(db, ws, await page(), { title, body: "Texto da página" }))!;
    await approveVersion(db, ws, pageId, id, user);
    return id;
  };

  beforeAll(async () => {
    pg = await freshDb();
    db = pgClient(pg);
    ({ ws, user } = await seedWorkspace(pg, "paginas"));
    pageId = (await pg.query<{ id: string }>(
      "insert into landing_pages (workspace_id, slug, title, body, published) values ($1,'feiras','No ar antes','x',true) returning id", [ws])).rows[0].id;
  }, 60_000);

  it("rascunho não aparece ao público; publicar, reverter e despublicar", async () => {
    const v2 = await draft("Rascunho novo");
    expect((await liveLanding(db, ws, "feiras"))!.content.title).toBe("No ar antes");
    const versions = (await listVersions(db, ws, pageId))!;
    expect(versions.map((v) => v.number)).toEqual([2, 1]);
    await publish(db, ws, pageId, v2);
    expect((await liveLanding(db, ws, "feiras"))!.content.title).toBe("Rascunho novo");
    await approveVersion(db, ws, pageId, versions[1].id, user);
    await publish(db, ws, pageId, versions[1].id);
    expect((await liveLanding(db, ws, "feiras"))!.content.title).toBe("No ar antes");
    await unpublish(db, ws, pageId);
    expect(await liveLanding(db, ws, "feiras")).toBeNull();
    expect((await pg.query("select 1 from landing_publications where page_id = $1", [pageId])).rows).toHaveLength(3);
    await publish(db, ws, pageId, v2);
  });

  it("teste A/B: variante estável, publicação travada, lead ligado à página e sem contar duas vezes", async () => {
    const b = await draft("Variante B");
    await startExperiment(db, ws, pageId, { versionB: b, hypothesis: "Título direto gera mais pedidos", minSample: 50, minDays: 1, maxDays: 30 });
    await expect(publish(db, ws, pageId, b)).rejects.toThrow("teste A/B");
    const [experiment] = await experimentsOf(db, ws, pageId);
    const visitor = visitorFor(experiment.id, "b");
    expect((await liveLanding(db, ws, "feiras", visitor))!.content.title).toBe("Variante B");
    expect((await liveLanding(db, ws, "feiras", visitorFor(experiment.id, "a")))!.content.title).toBe("Rascunho novo");
    const arm = (await resolveArm(db, ws, "feiras", visitor))!;
    await recordLandingEvent(db, ws, arm, "view");
    await recordLandingEvent(db, ws, arm, "view");
    const fields = {
      slug: "paginas", idempotency_key: crypto.randomUUID(), name: "Ana Teste", phone: "11999998888", page: "feiras",
      radar_visitor: visitor, page_variant: "a", page_version: b, utm_source: "google", utm_medium: "cpc",
    };
    expect(await submitQuote(db, fields, null)).toHaveProperty("protocol");
    const request = (await pg.query<{ id: string; origin: Record<string, string> }>("select id, origin from quote_requests where workspace_id = $1", [ws])).rows[0];
    expect(request.origin).toMatchObject({ channel: "google_ads", landing_page: "feiras", landing_variant: "b", landing_version: b });
    const results = await landingResults(db, ws, pageId, experiment, true);
    // A variante vem do servidor, não do que o formulário disse.
    expect(results.b).toMatchObject({ views: 1, leads: 1, orders: 0 });
    expect(results.a).toMatchObject({ views: 0, leads: 0 });
    expect(results.verdict!.winner).toBeNull();
    await anonymizeLandingEvents(db, ws, [request.id]);
    expect((await pg.query("select 1 from landing_events where visitor = $1", [visitor])).rows).toHaveLength(0);
    await unpublish(db, ws, pageId);
    expect((await experimentsOf(db, ws, pageId))[0].status).toBe("interrupted");
  });

  it("texto com credencial não vai ao ar", async () => {
    const bad = await saveDraft(db, ws, await page(), { title: "Página", body: "senha: abc12345" });
    await expect(publish(db, ws, pageId, bad!)).rejects.toThrow("não pode ser publicado");
  });
});

describe("permissão e migração ausente", () => {
  it("vendas não publica", async () => {
    const pg = await freshDb();
    const { ws, user } = await seedWorkspace(pg, "vendas-pagina", "sales");
    const page = (await pg.query<{ id: string }>("insert into landing_pages (workspace_id, slug, title) values ($1,'x','Página') returning id", [ws])).rows[0].id;
    const version = (await pg.query<{ id: string }>(
      `insert into landing_page_versions (workspace_id, page_id, number, content) values ($1,$2,1,'{"title":"Novo"}') returning id`, [ws, page])).rows[0].id;
    await asUser(pg, user, async () => {
      await expect(pg.query("select publish_landing_version($1,$2,$3)", [ws, page, version])).rejects.toThrow("Sem permissão");
    });
  }, 60_000);

  it("sem a 0038 a página e o formulário continuam funcionando", async () => {
    const pg = await freshDb();
    await pg.exec(`drop trigger landing_pages_approval on landing_pages;
      drop table landing_approvals, landing_events, landing_experiments, landing_publications, landing_page_versions;
      alter table landing_pages drop column extras, drop column published_version_id;`);
    const db = pgClient(pg);
    const { ws } = await seedWorkspace(pg, "sem-migracao");
    await pg.query("insert into landing_pages (workspace_id, slug, title, published) values ($1,'x','Página antiga',true)", [ws]);
    expect((await liveLanding(db, ws, "x", crypto.randomUUID()))!.content.title).toBe("Página antiga");
    await recordLandingEvent(db, ws, (await resolveArm(db, ws, "x", crypto.randomUUID()))!, "view");
    const page = (await pg.query<Parameters<typeof contentOf>[0]>("select * from landing_pages where workspace_id = $1", [ws])).rows[0];
    expect(await saveDraft(db, ws, page, { title: "Outro" })).toBeNull();
    expect(await submitQuote(db, { slug: "sem-migracao", idempotency_key: crypto.randomUUID(), name: "Ana", phone: "11999998888", page: "x" }, null))
      .toHaveProperty("protocol");
  }, 60_000);
});
