import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { countVisit } from "@/modules/materials/capture";
import { renderHtml, renderPdf } from "@/modules/materials/pdf";
import { edit, generate, publish as publishMaterial, report } from "@/modules/materials/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const now = new Date("2027-03-01T12:00:00Z");
let pg: PGlite, db: SupabaseClient, ws: string, user: string;
const one = async (sql: string, args: unknown[] = []) => (await pg.query<{ id: string }>(sql, args)).rows[0].id;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "lm"));
}, 60_000);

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
