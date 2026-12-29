/** R3-03 (pausa, público, janela, frescor, 429) e R3-04 (calendário, marca, custo). */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadFreshness } from "@/modules/ads/freshness";
import { diagnose } from "@/modules/ads/funnel";
import { json, waiting } from "@/modules/ads/http";
import { brandGuidance, loadBrand, saveBrand } from "@/modules/marketing/brand";
import { createItem, setOwner, suggestEditorial } from "@/modules/marketing/editorial";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, n = 0;
beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); waiting.sleep = async () => {}; });

describe("429 e quota", () => {
  const reply = (status: number, body: unknown = {}, headers?: Record<string, string>) => new Response(JSON.stringify(body), { status, headers });
  it("leitura espera e repete; escrita é enviada uma única vez", async () => {
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(429)).mockResolvedValueOnce(reply(400, { error: { code: 17, message: "limite" } }))
      .mockResolvedValueOnce(reply(200, { ok: 1 }));
    expect(await json(read, "https://x.invalid", {}, { read: true })).toEqual({ ok: 1 });
    expect(read).toHaveBeenCalledTimes(3);
    const write = vi.fn<typeof fetch>().mockResolvedValue(reply(429));
    await expect(json(write, "https://x.invalid", { method: "POST" })).rejects.toMatchObject({ status: 429 });
    expect(write).toHaveBeenCalledTimes(1);
  });
  it("espera longa não prende a execução", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(reply(429, {}, { "retry-after": "3600" }));
    await expect(json(f, "https://x.invalid", {}, { read: true })).rejects.toMatchObject({ status: 429 });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("janela e frescor", () => {
  it("pedido fora da janela não conta como orçamento perdido", () => {
    const lead = (outside: boolean) => ({ created_at: "2026-09-01T00:00:00Z", qualified_at: "2026-09-02T00:00:00Z", won_at: null, quoted_at: "2026-09-02T00:00:00Z", form: false, outside_window: outside });
    const d = (outside: boolean) => diagnose({ delivery: { impressions: 0, clicks: 0, costCents: null }, leads: Array.from({ length: 6 }, () => lead(outside)), marginCents: null, now: new Date("2026-12-26T00:00:00Z") }).map((x) => x.kind);
    expect(d(false)).toContain("closing");
    expect(d(true)).not.toContain("closing");
  });
  it("mostra o último dia por fonte e marca atraso", async () => {
    const { ws } = await seedWorkspace(pg, `fresh${++n}`);
    await pg.query("insert into ad_metrics (workspace_id, channel, campaign_external_id, day, source) values ($1,'instagram','1','2026-12-20','api'), ($1,'instagram','1','2026-12-25','file'), ($1,'google_search','1','2026-12-26','demo')", [ws]);
    expect(await loadFreshness(db, ws, "2026-12-26")).toMatchObject([
      { channel: "instagram", source: "api", day: "2026-12-20", stale: true },
      { channel: "instagram", source: "file", day: "2026-12-25", stale: false },
    ]);
  });
});

describe("calendário editorial e marca", () => {
  const day = "2026-11-16";

  it("responsável precisa ser da equipe da própria empresa", async () => {
    const a = await seedWorkspace(pg, `own${++n}`), b = await seedWorkspace(pg, `own${++n}`);
    const base = { day, theme: "Tema", objective: "awareness", segment: null, channel: "email", product_id: null, calendar_event_id: null };
    expect(await createItem(db, a.ws, a.user, { ...base, owner_id: b.user })).toMatchObject({ error: expect.stringContaining("equipe") });
    const made = await createItem(db, a.ws, a.user, { ...base, owner_id: a.user }) as { id: string };
    expect(await setOwner(db, a.ws, made.id, b.user)).toMatchObject({ error: expect.stringContaining("equipe") });
    expect(await setOwner(db, a.ws, made.id, null)).toEqual({ ok: true });
  });

  const form = { logo_url: "", rights_note: "", colors: "#112233", voice: "", audience: "", differentials: "Gravação própria", restrictions: "", channel_tones: "", visual_references: "Fundo claro" };
  it("cores, diferenciais e referências orientam a escrita", async () => {
    const { ws, user } = await seedWorkspace(pg, `brand${++n}`);
    expect(await saveBrand(db, ws, user, form)).toEqual({ ok: true });
    const text = brandGuidance((await loadBrand(db, ws)).brand, "email");
    for (const part of ["#112233", "Gravação própria", "Fundo claro"]) expect(text).toContain(part);
  });

  it("sem a 0058 nada quebra", async () => {
    const old = await freshDb(), client = pgClient(old);
    await old.exec("alter table editorial_items drop column source_key; alter table brand_profiles drop column visual_references");
    const { ws, user } = await seedWorkspace(old, "antes0058");
    await old.query("insert into calendar_events (workspace_id, name, year, month, starts_on, lead_days, source_name) values ($1,'Natal',2026,12,'2026-12-25',60,'teste')", [ws]);
    expect(await suggestEditorial(client, ws, day, { goalAtRisk: true })).toBe(0);
    expect(await saveBrand(client, ws, user, { ...form, visual_references: "" })).toEqual({ ok: true });
    expect((await loadBrand(client, ws)).brand?.colors).toEqual(["#112233"]);
    expect(await saveBrand(client, ws, user, form)).toMatchObject({ error: expect.stringContaining("0058") });
  });
});
