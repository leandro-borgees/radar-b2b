import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { countVisit } from "@/modules/materials/capture";
import { renderHtml, renderPdf } from "@/modules/materials/pdf";
import { edit, generate, publish as publishMaterial, report } from "@/modules/materials/service";
import {
  anonymizeLandingEvents, approveVersion, landingResults, listBlocks, listVersions, liveLanding, movedSlug, ownPhoto, publish, recordLandingEvent, redirectFor,
  renamePage, resolveArm, saveDraft, unpublishTo,
} from "@/modules/site/landing";
import { submitQuote } from "@/modules/site/submit";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const now = new Date("2027-03-01T12:00:00Z");
let pg: PGlite, db: SupabaseClient, ws: string, user: string;
const one = async (sql: string, args: unknown[] = []) => (await pg.query<{ id: string }>(sql, args)).rows[0].id;
const page = (slug: string) => one("insert into landing_pages (workspace_id,slug,title,body,published) values ($1,$2,'Página no ar','x',true) returning id", [ws, slug]);
const row = async (id: string) => (await pg.query<never>("select * from landing_pages where id=$1", [id])).rows[0];

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "lm"));
}, 60_000);

describe("páginas", () => {
  it("fotos só da própria página; blocos e alternativos entram na checagem; data validada", async () => {
    const id = await page("fotos");
    const path = `${ws}/landing/${id}/${crypto.randomUUID()}.png`;
    expect(ownPhoto(ws, id, path)).toBe(true);
    for (const bad of [`${crypto.randomUUID()}/landing/${id}/a.png`, `${ws}/landing/${id}/../x.png`, "https://fora.exemplo/a.png"]) {
      await expect(saveDraft(db, ws, await row(id), { title: "Página", photos: [{ path: bad, alt: "uma foto" }] })).rejects.toThrow("Foto inválida");
    }
    await expect(saveDraft(db, ws, await row(id), { title: "Página", event_date: "2027-02-31" })).rejects.toThrow("Data do evento");
    const version = await saveDraft(db, ws, await row(id), { title: "Página", event_date: "2027-05-10",
      photos: [{ path, alt: "Caneca na mesa" }], blocks: [{ heading: "Como funciona", body: "Passos" }] });
    await approveVersion(db, ws, id, version!, user);
    await publish(db, ws, id, version!);
    expect((await liveLanding(db, ws, "fotos"))!.content).toMatchObject({ event_date: "2027-05-10", photos: [{ path }], blocks: [{ heading: "Como funciona" }] });
    const bad = await saveDraft(db, ws, await row(id), { title: "Página", blocks: [{ heading: "x", body: "senha: abc12345" }] });
    await expect(publish(db, ws, id, bad!)).rejects.toThrow("não pode ser publicado");
    expect((await listVersions(db, ws, id))!.at(-1)!.content.photos).toEqual([]);
    expect(await listBlocks(db, ws)).toEqual([]);
  });

  it("endereço antigo leva ao novo, sem ciclo; despublicar escolhe destino interno", async () => {
    const id = await page("velho");
    const other = await page("outra");
    await expect(renamePage(db, ws, id, "outra")).rejects.toThrow("Já existe");
    await renamePage(db, ws, id, "novo");
    expect(await redirectFor(db, ws, "velho")).toEqual({ to: "novo", permanent: true });
    expect(await movedSlug(db, ws, "velho")).toBe("novo");
    await unpublishTo(db, ws, id, other);
    expect(await redirectFor(db, ws, "novo")).toEqual({ to: "outra", permanent: false });
    expect(await redirectFor(db, ws, "velho")).toEqual({ to: "outra", permanent: false });
    await unpublishTo(db, ws, other, "home");
    // O destino também saiu do ar: segue um salto, até o que foi escolhido para ele.
    expect(await redirectFor(db, ws, "novo")).toEqual({ to: null, permanent: false });
    expect(await redirectFor(db, ws, "outra")).toEqual({ to: null, permanent: false });
    await expect(unpublishTo(db, ws, id, crypto.randomUUID())).rejects.toThrow("Destino inválido");
    await expect(pg.query("insert into landing_redirects (workspace_id,from_slug,reason) values ($1,'https://fora','removed')", [ws])).rejects.toThrow();
    // Outra página publicada no endereço antigo vence o redirecionamento no formulário.
    const again = await page("velho");
    const sent = await submitQuote(db, { slug: "lm", idempotency_key: crypto.randomUUID(), name: "Ana", phone: "11 97777-6666", page: "velho" }, null);
    expect(sent).toHaveProperty("protocol");
    expect((await pg.query<{ p: string }>("select origin->>'landing_page' p from quote_requests where workspace_id=$1", [ws])).rows.at(-1)!.p).toBe("velho");
    await pg.query("delete from landing_pages where id=$1", [again]);
    await pg.query("insert into seasonal_plans (workspace_id,event_name,edition,target_date,windows,landing_slug) values ($1,'e',2027,'2027-05-01','{}','fotos')", [ws]);
    await expect(renamePage(db, ws, await one("select id from landing_pages where slug='fotos'"), "outro-nome")).rejects.toThrow("sazonal");
  });

  it("abandono conta quem começou e não enviou, sem dado digitado, e sobrevive à anonimização", async () => {
    const id = await page("abandono");
    const visit = async (visitor: string | undefined, kind: "view" | "start" | "lead", request?: string) =>
      recordLandingEvent(db, ws, (await resolveArm(db, ws, "abandono", visitor))!, kind, request);
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    const request = await one(`insert into quote_requests (workspace_id,protocol,idempotency_key,public_ref,payload,origin)
      values ($1,'P1',gen_random_uuid(),'r1','{}','{}') returning id`, [ws]).catch(() => undefined);
    for (const v of [a, b]) { await visit(v, "view"); await visit(v, "start"); await visit(v, "start"); }
    await visit(undefined, "start");
    await visit(a, "lead", request ?? crypto.randomUUID());
    expect((await landingResults(db, ws, id, null, false)).a).toMatchObject({ views: 2, started: 2, abandoned: 1 });
    if (request) await anonymizeLandingEvents(db, ws, [request]);
    expect((await landingResults(db, ws, id, null, false)).a).toMatchObject({ started: 2, abandoned: 1 });
  });
});

const checks = { facts: true, brand: true, rights: true };
describe("materiais", () => {
  it("editar cria versão, preço não muda, segmento não aposenta o geral, visitas agregadas", async () => {
    const product = await one("insert into products (workspace_id,slug,name,published) values ($1,'caneca','Caneca',true) returning id", [ws]);
    await pg.query(`insert into product_commercials (workspace_id,product_id,price_tiers) values ($1,$2,'[{"min_quantity":50,"unit_price_cents":1990}]')`, [ws, product]);
    const o = { userId: user, siteBase: "https://radar.exemplo", now };
    const general = await generate(db, ws, "budget_guide", o);
    await publishMaterial(db, ws, general, user, checks, now);
    const variant = await generate(db, ws, "budget_guide", { ...o, segment: "Escolas", objective: "captar escolas" });
    await publishMaterial(db, ws, variant, user, checks, now);
    const all = (await pg.query<{ slug: string; status: string; briefing: unknown; content: never }>(
      "select slug,status,briefing,content from materials where workspace_id=$1 order by slug", [ws])).rows;
    expect(all.map((m) => m.status)).toEqual(["published", "published"]);
    expect(all[1].briefing).toMatchObject({ segment: "Escolas" });
    expect(JSON.stringify(all[1].content)).not.toContain("captar escolas");

    const c = (all[0] as unknown as { content: { title: string; intro: string; sections: { heading: string; items: string[] }[]; notes: string[] } }).content;
    const input = { title: "Guia revisto", intro: c.intro, sections: c.sections, notes: c.notes };
    await expect(edit(db, ws, general, { ...input, sections: [{ heading: "h", items: ["Caneca: R$ 1,00 por unidade"] }] }, user)).rejects.toThrow("Preço");
    const next = await edit(db, ws, general, input, user);
    const v2 = (await pg.query("select version,status,title from materials where id=$1", [next])).rows[0];
    expect(v2).toEqual({ version: 2, status: "draft", title: "Guia revisto" });
    const next2 = await edit(db, ws, next, input, user);
    expect((await pg.query<{ status: string }>("select status from materials where id in ($1,$2) order by version", [next, next2])).rows.map((r) => r.status))
      .toEqual(["superseded", "draft"]);

    await expect(edit(db, ws, next2, { ...input, sections: [{ heading: "h", items: ["Caneca: 9,90 por unidade"] }] }, user)).rejects.toThrow("Preço");
    await expect(publishMaterial(db, ws, next2, user, checks, new Date("2027-07-01T12:00:00Z"))).rejects.toThrow("venceram");
    await expect(generate(db, ws, "gift_guide", { ...o, segment: "x", focus: "occasion:y" })).rejects.toThrow("recorte");

    const slug = all[0].slug;
    await countVisit(db, ws, slug, now);
    await countVisit(db, ws, slug, now);
    await countVisit(db, ws, "nao-existe", now);
    expect((await report(db, ws)).bySlug).toEqual([expect.objectContaining({ slug, visits: 2, captures: 0 })]);
  });

  it("PDF marcado, com links só quando pedidos", () => {
    const doc = { title: "Guia", intro: "Veja https://radar.exemplo/s/lm.", notes: [`https://radar.exemplo/${"a".repeat(150)}`, "https://radar.exemplo/b?a=x%26y"],
      sections: [{ heading: "h", items: Array.from({ length: 90 }, (_, i) => `item ${i}`) }] };
    const plain = Buffer.from(renderPdf(doc)).toString("latin1");
    expect(plain).not.toContain("/Annot");
    for (const t of ["/Marked true", "/StructTreeRoot", "/S /H1", "/S /H2", "/S /LI", "/Lang (pt-BR)", "/Artifact BMC"]) expect(plain).toContain(t);
    const text = Buffer.from(renderPdf(doc, { links: true })).toString("latin1");
    expect(text).toContain("/URI (https://radar.exemplo/s/lm)");
    expect(text).toContain("/URI (https://radar.exemplo/b?a=x%26y)");
    expect(text.match(/\/Subtype \/Link/g)!.length).toBeGreaterThanOrEqual(3);
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    const offsets = [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
    offsets.forEach((at, i) => expect(text.slice(at).startsWith(`${i + 1} 0 obj`)).toBe(true));
    // Toda referência aponta para um objeto que existe.
    for (const m of text.matchAll(/(\d+) 0 R/g)) expect(Number(m[1])).toBeLessThanOrEqual(offsets.length);
    expect(renderHtml({ ...doc, type: "gift_guide", asOf: "2027-01-01" })).toContain('<a href="https://radar.exemplo/s/lm"');
  });
});

describe("sem a migração 0046", () => {
  it("o que existia continua funcionando", async () => {
    const old = await freshDb();
    await old.exec("drop table landing_blocks, landing_redirects, material_visits; drop function rename_landing, count_material_visit; alter table materials drop column briefing; alter table landing_events drop constraint landing_events_kind_check; alter table landing_events add constraint landing_events_kind_check check (kind in ('view','lead'));");
    const oldDb = pgClient(old);
    const seeded = await seedWorkspace(old, "antigo");
    const id = (await old.query<{ id: string }>("insert into landing_pages (workspace_id,slug,title,published) values ($1,'p','Página',true) returning id", [seeded.ws])).rows[0].id;
    expect(await redirectFor(oldDb, seeded.ws, "nada")).toBeNull();
    expect(await listBlocks(oldDb, seeded.ws)).toBeNull();
    await recordLandingEvent(oldDb, seeded.ws, (await resolveArm(oldDb, seeded.ws, "p", crypto.randomUUID()))!, "start");
    await expect(renamePage(oldDb, seeded.ws, id, "q")).rejects.toThrow("0046");
    await unpublishTo(oldDb, seeded.ws, id, "");
    await generate(oldDb, seeded.ws, "event_checklist", { userId: seeded.user, siteBase: "https://radar.exemplo", now });
    expect((await report(oldDb, seeded.ws)).bySlug).toEqual([]);
  });
});
