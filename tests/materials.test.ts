import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { deliver, submitCapture } from "@/modules/materials/capture";
import { renderHtml, renderPdf } from "@/modules/materials/pdf";
import { generate, loadSource, markTest, publish, report, revoke } from "@/modules/materials/service";
import { buildMaterial, TYPES, type MaterialType } from "@/modules/materials/templates";
import { anonymizeSubject, exportSubject } from "@/modules/privacy/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string, user: string;
const now = new Date("2027-03-01T12:00:00Z");
const one = async (sql: string, args: unknown[] = []) => (await pg.query<{ id: string }>(sql, args)).rows[0]?.id;
const scalar = async (sql: string, args: unknown[] = []) => Object.values((await pg.query<Record<string, unknown>>(sql, args)).rows[0])[0];
const checks = { facts: true, brand: true, rights: true };

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "materiais"));
  await pg.query("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Novo','open',0)", [ws]);
});

/** Confere a tabela xref byte a byte e o número de páginas. */
function checkPdf(bytes: Uint8Array) {
  const text = Buffer.from(bytes).toString("latin1");
  expect(text.startsWith("%PDF-1.7")).toBe(true);
  expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
  expect(text.slice(xref, xref + 4)).toBe("xref");
  const offsets = [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
  offsets.forEach((at, i) => expect(text.slice(at).startsWith(`${i + 1} 0 obj`)).toBe(true));
  for (const m of text.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)endstream/g)) expect(m[2]).toHaveLength(Number(m[1]));
  return text;
}

describe("conteúdo", () => {
  it("sem dados não gera material vazio", async () => {
    const source = await loadSource(db, ws, "https://radar.exemplo", now);
    for (const type of ["gift_guide", "endomarketing_calendar", "kit_catalog", "budget_guide"] as const) {
      expect(() => buildMaterial(type, source)).toThrow();
    }
  });

  it("gera os cinco em PDF válido, sem custo, margem nem produto oculto", async () => {
    const product = (slug: string, name: string, published: boolean) => one(
      "insert into products (workspace_id,slug,name,material,min_quantity,published) values ($1,$2,$3,'Cerâmica (fosca)',50,$4) returning id", [ws, slug, name, published]);
    const mug = await product("caneca", "Caneca \\ edição \"ação\"", true);
    const hidden = await product("oculto", "Produto oculto", false);
    await pg.query(`insert into product_commercials (workspace_id,product_id,cost_cents,min_margin_bps,conditions,price_tiers)
      values ($1,$2,777,3333,'fornecedor secreto','[{"min_quantity":50,"unit_price_cents":1990}]')`, [ws, mug]);
    await pg.query("insert into kits (workspace_id,name,occasion,tier,items) values ($1,'Boas-vindas','Integração','economy',$2)",
      [ws, JSON.stringify([{ product_id: mug, per_kit: 1 }])]);
    await pg.query("insert into kits (workspace_id,name,occasion,tier,items) values ($1,'Com oculto','x','premium',$2)",
      [ws, JSON.stringify([{ product_id: hidden, per_kit: 1 }])]);
    await pg.query("insert into calendar_events (workspace_id,name,year,month,starts_on,category,source_name) values ($1,'Dia das Mães',2027,5,'2027-05-09','seasonal','t')", [ws]);
    const source = await loadSource(db, ws, "https://radar.exemplo", now);
    for (const type of Object.keys(TYPES) as MaterialType[]) {
      const content = buildMaterial(type, source);
      const all = checkPdf(renderPdf(content)) + JSON.stringify(content) + renderHtml(content);
      for (const secret of ["777", "7,77", "3333", "fornecedor secreto", "oculto"]) expect(all.replace(/\d{10} 00000 n/g, "")).not.toContain(secret);
    }
    expect(buildMaterial("budget_guide", source).sections[0].items[0]).toMatch(/19,90 por unidade, a partir de 50/);
  });

  it("quebra em várias páginas", () => {
    const text = checkPdf(renderPdf({ type: "gift_guide", title: "T", intro: "i", notes: [], asOf: "2027-01-01",
      sections: [{ heading: "h", items: Array.from({ length: 120 }, (_, i) => `item ${i}`) }] }));
    expect(Number(/\/Count (\d+)/.exec(text)![1])).toBeGreaterThan(1);
  });
});

describe("captura e entrega", () => {
  const fields = (material: string, extra: Record<string, string> = {}) => ({
    slug: "materiais", material, idempotency_key: crypto.randomUUID(), name: "Maria Souza", phone: "11 98888-7777",
    company: "Empresa Alfa", utm_campaign: "guia", ...extra,
  });
  const ok = async (f: Record<string, string>) => {
    const r = await submitCapture(db, f, now);
    if ("error" in r) throw new Error(r.error);
    return r.token;
  };
  const make = async (type: MaterialType) => {
    const id = await generate(db, ws, type, { userId: user, siteBase: "https://radar.exemplo", now });
    await publish(db, ws, id, user, checks, now);
    return id;
  };

  it("exige aprovação, não duplica contato, não vira consentimento e expira ou revoga", async () => {
    const draft = await generate(db, ws, "gift_guide", { userId: user, siteBase: "https://radar.exemplo", now });
    const slug = "guia-de-brindes-corporativos";
    expect(await submitCapture(db, fields(slug), now)).toMatchObject({ status: 404 });
    await expect(publish(db, ws, draft, user, { ...checks, rights: false }, now)).rejects.toThrow(/direitos/);
    await publish(db, ws, draft, user, checks, now);
    await expect(pg.query("update materials set title = 'x' where id = $1", [draft])).rejects.toThrow(/imutável/);

    const form = fields(slug);
    await ok(form);
    const token = await ok(form);
    await make("event_checklist");
    await ok(fields("checklist-de-brindes-para-eventos"));
    expect(await scalar("select count(*)::int from contacts where workspace_id=$1", [ws])).toBe(1);
    expect(await scalar("select count(*)::int from companies where workspace_id=$1", [ws])).toBe(1);
    expect(await scalar("select count(*)::int from opportunities where workspace_id=$1", [ws])).toBe(1);
    expect(await scalar("select count(*)::int from material_downloads where workspace_id=$1", [ws])).toBe(2);
    expect(await scalar("select whatsapp_permission from contacts where workspace_id=$1", [ws])).toBe("unknown");

    expect((await deliver(db, token, now))?.slug).toBe(slug);
    expect(await deliver(db, token, new Date("2027-03-09T12:00:00Z"))).toBeNull();
    const v2 = await make("gift_guide");
    expect(await deliver(db, token, now)).toBeNull(); // versão corrigida aposenta o link antigo
    const fresh = await ok(fields(slug));
    await revoke(db, ws, v2, now);
    expect(await deliver(db, fresh, now)).toBeNull();

    // Oportunidade encerrada não engole o pedido seguinte.
    await pg.query("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Perdido','lost',9)", [ws]);
    await pg.query("update opportunities set stage_id=(select id from funnel_stages where workspace_id=$1 and kind='lost') where workspace_id=$1", [ws]);
    await make("gift_guide");
    await ok(fields(slug));
    expect(await scalar("select count(*)::int from opportunities where workspace_id=$1", [ws])).toBe(2);

    let r = await report(db, ws);
    expect(r.bySlug.find((x) => x.slug === slug)).toMatchObject({ captures: 3, contacts: 1, delivered: 1, leads: 2, orders: 0, revenueCents: 0 });
    for (const row of r.rows) await markTest(db, ws, row.id, true);
    r = await report(db, ws);
    expect(r.bySlug).toEqual([]);
  });

  it("descadastrado continua descadastrado e a anonimização apaga o vínculo", async () => {
    await pg.query("delete from rate_limits"); // o mesmo telefone já pediu cinco vezes nesta hora
    await make("kit_catalog");
    const contact = (await one("select id from contacts where workspace_id=$1", [ws]))!;
    await pg.query("update contacts set whatsapp_permission='opted_out' where id=$1", [contact]);
    await pg.query("delete from opportunities where workspace_id=$1", [ws]);
    const token = await ok(fields("catalogo-de-kits", { marketing: "on" }));
    expect((await deliver(db, token, now))?.slug).toBe("catalogo-de-kits");
    expect(await scalar("select whatsapp_permission from contacts where id=$1", [contact])).toBe("opted_out");
    expect(await scalar("select count(*)::int from opportunities where workspace_id=$1", [ws])).toBe(0);

    const exported = await exportSubject(db, ws, contact);
    expect(exported.materialDownloads.length).toBeGreaterThan(0);
    expect(JSON.stringify(exported.materialDownloads)).not.toMatch(/token_hash":"/);
    await anonymizeSubject(db, ws, contact);
    expect(await scalar("select count(*)::int from material_downloads where token_hash is not null", [])).toBe(0);
    expect(await deliver(db, token, now)).toBeNull();
  });
});
