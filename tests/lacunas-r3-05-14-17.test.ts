import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { submitCapture } from "@/modules/materials/capture";
import { generate, publish as publishMaterial } from "@/modules/materials/service";
import { buildMaterial } from "@/modules/materials/templates";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const now = new Date("2027-03-01T12:00:00Z");
let pg: PGlite, db: SupabaseClient, ws: string, user: string;
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await pg.query<T>(sql, args)).rows;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "lac"));
  await pg.query("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Novo','open',1)", [ws]);
  await pg.query("insert into products (workspace_id,name,slug,published,available,min_quantity) values ($1,'Caneca','caneca',true,true,1)", [ws]);
}, 60_000);

describe("materiais", () => {
  it("cita fontes; opt-in marcado vai ao contato, com score e tarefa uma única vez", async () => {
    const c = buildMaterial("endomarketing_calendar", { today: "2027-01-01", brand: { name: "M", whatsapp: null, site: "https://m.exemplo" }, products: [], kits: [],
      events: [{ name: "A", year: 2027, month: 3, starts_on: "2027-03-01", date_status: "confirmed", source_name: "Portaria", source_url: "https://fonte.exemplo/p" },
        { name: "B", year: 2027, month: 4, starts_on: null, date_status: "estimated", source_name: "Copiado de 2026", source_url: null }] });
    expect(c.notes.join("\n")).toContain("Fonte de A: Portaria · https://fonte.exemplo/p");
    expect(c.notes.join("\n")).not.toContain("Copiado");

    const material = await generate(db, ws, "gift_guide", { userId: user, siteBase: "https://m.exemplo", now });
    await publishMaterial(db, ws, material, user, { facts: true, brand: true, rights: true }, now);
    const slug = (await rows<{ slug: string; content: { notes: string[] } }>("select slug,content from materials where id=$1", [material]))[0];
    expect(slug.content.notes.join("\n")).toContain("Fonte dos itens: catálogo publicado em https://m.exemplo/s/lac");

    const capture = (phone: string, extra: Record<string, string> = {}) => submitCapture(db,
      { slug: "lac", material: slug.slug, idempotency_key: crypto.randomUUID(), name: "Bia", phone, ...extra }, now);
    const contact = async (phone: string) => (await rows<{ whatsapp_permission: string }>("select whatsapp_permission from contacts where workspace_id=$1 and phone like $2", [ws, `%${phone.slice(-9)}`]))[0];
    const tasks = () => rows<{ title: string }>("select title from tasks where workspace_id=$1 and dedupe_key like 'material-followup:%'", [ws]);

    expect(await capture("11 96666-0001")).toHaveProperty("token");
    expect((await contact("+5511966660001")).whatsapp_permission).toBe("unknown");
    expect(await tasks()).toEqual([]);
    expect((await rows("select 1 from opportunities where workspace_id=$1 and title like 'Material:%' and score_detail is not null", [ws]))).toHaveLength(1);

    await capture("11 96666-0002", { marketing: "on" });
    await capture("11 96666-0002", { marketing: "on" });
    expect((await contact("+5511966660002")).whatsapp_permission).toBe("marketing");
    expect(await tasks()).toHaveLength(1);
    expect((await tasks())[0].title).not.toContain("Bia");
  });
});
