import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { submitCapture } from "@/modules/materials/capture";
import { generate, publish as publishMaterial } from "@/modules/materials/service";
import { buildMaterial } from "@/modules/materials/templates";
import { approvedVersions, approveVersion, listVersions, liveLanding, publish, saveDraft, startExperiment } from "@/modules/site/landing";
import { submitQuote } from "@/modules/site/submit";
import { createPlan, loadPlans, suggestions, syncPlans } from "@/modules/seasonal/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const now = new Date("2027-03-01T12:00:00Z");
let pg: PGlite, db: SupabaseClient, ws: string, user: string;
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await pg.query<T>(sql, args)).rows;
const one = async (sql: string, args: unknown[] = []) => (await rows<{ id: string }>(sql, args))[0].id;
const page = (slug: string) => one("insert into landing_pages (workspace_id,slug,title,body) values ($1,$2,'Página','x') returning id", [ws, slug]);
const row = async (id: string) => (await pg.query<never>("select * from landing_pages where id=$1", [id])).rows[0];

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "lac"));
  await pg.query("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Novo','open',1)", [ws]);
}, 60_000);

describe("aprovação antes de publicar", () => {
  it("bloqueia versão sem aprovação (inclusive pela RPC e como variante B) e libera depois", async () => {
    const id = await page("aprova");
    const a = (await saveDraft(db, ws, await row(id), { title: "Versão A" }))!;
    await expect(publish(db, ws, id, a)).rejects.toThrow("não foi aprovada");
    await expect(pg.query("select publish_landing_version($1,$2,$3)", [ws, id, a])).rejects.toThrow("não foi aprovada");
    await approveVersion(db, ws, id, a, user);
    await approveVersion(db, ws, id, a, user);
    await publish(db, ws, id, a);
    const b = (await saveDraft(db, ws, await row(id), { title: "Versão B" }))!;
    const test = { versionB: b, hypothesis: "Título novo converte mais", minSample: 50, minDays: 1, maxDays: 30 };
    await expect(startExperiment(db, ws, id, test)).rejects.toThrow("não foi aprovada");
    expect((await approvedVersions(db, ws, id))).toEqual(new Set([a]));
  });

  it("mídia não aprova (RLS)", async () => {
    const id = await page("midia");
    const v = (await saveDraft(db, ws, await row(id), { title: "Versão" }))!;
    const media = await one("insert into auth.users (id,email) values (gen_random_uuid(),'midia@teste.invalid') returning id");
    await pg.query("insert into memberships (workspace_id,user_id,role) values ($1,$2,'media')", [ws, media]);
    await expect(asUser(pg, media, () => pg.query(
      "insert into landing_approvals (workspace_id,page_id,version_id,approved_by) values ($1,$2,$3,$4)", [ws, id, v, media]))).rejects.toThrow(/row-level/);
  });
});

describe("aprovação: API direta, conteúdo antigo e migração", () => {
  it("mídia não troca o que está no ar nem a variante B; o já publicado volta ao ar; sem a 0055 publica como antes", async () => {
    const media = await one("insert into auth.users (id,email) values (gen_random_uuid(),'m2@teste.invalid') returning id");
    await pg.query("insert into memberships (workspace_id,user_id,role) values ($1,$2,'media')", [ws, media]);
    const id = await page("direto");
    const a = (await saveDraft(db, ws, await row(id), { title: "Aprovada" }))!;
    const b = (await saveDraft(db, ws, await row(id), { title: "Sem aprovação" }))!;
    await approveVersion(db, ws, id, a, user);
    const as = (sql: string, args: unknown[]) => asUser(pg, media, () => pg.query(sql, args));
    await expect(as("update landing_pages set published=true where id=$1", [id])).rejects.toThrow("versão aprovada");
    await as("select publish_landing_version($1,$2,$3)", [ws, id, a]);
    await expect(as("update landing_pages set title='Trocado' where id=$1", [id])).rejects.toThrow("versão aprovada");
    await expect(as("update landing_pages set published_version_id=null, body='y' where id=$1", [id])).rejects.toThrow("versão aprovada");
    await as("insert into landing_experiments (workspace_id,page_id,hypothesis,version_a,version_b,min_sample) values ($1,$2,'hipótese de teste',$3,$4,50)", [ws, id, b, a]);
    await expect(as("update landing_experiments set version_a=$2, version_b=$3 where page_id=$1", [id, a, b])).rejects.toThrow("não foi aprovada");

    // Migração sobre dados já publicados: a versão publicada antes continua podendo voltar.
    await pg.exec(`drop trigger landing_pages_approval on landing_pages; drop trigger landing_experiments_approval on landing_experiments;
      drop function private.require_landing_approval(); drop table landing_approvals; delete from landing_experiments;`);
    expect(await approvedVersions(db, ws, id)).toBeNull();
    await publish(db, ws, id, b);
    await pg.exec(readFileSync("supabase/migrations/0055_landing_approval.sql", "utf8"));
    expect(await approvedVersions(db, ws, id)).toEqual(new Set([a, b]));
  });
});

describe("página: objetivo, produtos e formulário", () => {
  it("guarda escolha e valida o formulário configurado sem perder pedido de formulário antigo", async () => {
    const id = await page("campos");
    const product = await one("insert into products (workspace_id,name,slug,published,available,min_quantity) values ($1,'Caneca','caneca',true,true,1) returning id", [ws]);
    const v = (await saveDraft(db, ws, await row(id), { title: "Campos", objective: "Gerar pedidos", product_ids: [product],
      form: { company: "required", city: "hidden", custom: [{ key: "cor", label: "Cor", type: "text", required: true, options: [] }] } }))!;
    await approveVersion(db, ws, id, v, user);
    await publish(db, ws, id, v);
    expect((await liveLanding(db, ws, "campos"))!.content).toMatchObject({ objective: "Gerar pedidos", product_ids: [product], form: { company: "required", quantity: "optional" } });
    const fields = (extra: Record<string, string> = {}) => ({ slug: "lac", idempotency_key: crypto.randomUUID(), name: "Ana", phone: "11 97777-1111", page: "campos", ...extra });
    expect(await submitQuote(db, fields(), null)).toMatchObject({ error: 'Preencha "Empresa".' });
    expect(await submitQuote(db, fields({ company: "Acme" }), null)).toMatchObject({ error: 'Preencha "Cor".' });
    expect(await submitQuote(db, fields({ company: "Acme", pf_cor: "Azul", city: "Santos" }), null)).toHaveProperty("protocol");
    const [sent] = await rows<{ city: string | null; description: string }>("select city,description from quote_requests where workspace_id=$1", [ws]);
    expect(sent.city).toBeNull();
    expect(sent.description).toBe("Cor: Azul\nPágina: campos");
    expect(await submitQuote(db, fields({ page_version: crypto.randomUUID() }), null)).toHaveProperty("protocol");
    const cleared = (await saveDraft(db, ws, await row(id), { title: "Campos", product_ids: [] }))!;
    expect((await listVersions(db, ws, id))!.find((x) => x.id === cleared)!.content).toMatchObject({ product_ids: [], form: { company: "optional" } });
  });
});

describe("sazonal", () => {
  const event = (name: string, lead: number) => one(
    "insert into calendar_events (workspace_id,name,year,month,starts_on,source_name,lead_days) values ($1,$2,2027,12,'2027-12-25','t',$3) returning id", [ws, name, lead]);

  it("usa a antecedência do calendário e acompanha a edição sem perder a situação; sugestões só com base", async () => {
    const eventId = await event("Natal", 90);
    const { id } = await createPlan(db, ws, eventId, { userId: user, timezone: "America/Sao_Paulo", now });
    const get = async () => (await loadPlans(db, ws)).find((p) => p.id === id)!;
    expect((await get()).windows).toMatchObject({ planning: 150, qualification: 120, campaign: 90, followup: 30 });
    expect(await suggestions(db, ws, await get())).toEqual({ budget: null, kits: [] });
    await pg.query("update seasonal_plans set status='approved' where id=$1", [id]);
    await pg.query("update calendar_events set lead_days=45 where id=$1", [eventId]);
    expect(await syncPlans(db, ws)).toBe(1);
    const p = await get();
    expect(p).toMatchObject({ status: "approved", revision: 1 });
    expect(p.steps.find((s) => s.key === "campanha")!.due_on).toBe("2027-11-10");
    expect(await syncPlans(db, ws)).toBe(0);

    await pg.query("insert into seasonal_plans (workspace_id,event_name,edition,target_date,windows,budget_cents) values ($1,'Natal',2026,'2026-12-25','{}',50000)", [ws]);
    const product = await one("select id from products where workspace_id=$1 limit 1", [ws]);
    await pg.query("insert into kits (workspace_id,name,occasion,tier,items) values ($1,'Kit Natal','Natal','economy',$2)",
      [ws, JSON.stringify([{ product_id: product, per_kit: 1 }])]);
    expect(await suggestions(db, ws, p)).toMatchObject({ budget: { cents: 50000 }, kits: [{ name: "Kit Natal" }] });
  });
});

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
