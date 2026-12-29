import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { advanceStage, createOpportunity, ensureStages, moveStage } from "@/modules/crm/service";
import { canonicalStage, stageByKey } from "@/modules/crm/stages";
import { countVisit, deliver, submitCapture } from "@/modules/materials/capture";
import { FUNNEL_EVENT_VERSION, loadFunnelEvents } from "@/modules/reports/events";
import { generate, publish, report } from "@/modules/materials/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string, user: string;
const TZ = "America/Sao_Paulo";
const one = async <T = string>(sql: string, p: unknown[] = []) => Object.values((await pg.query<Record<string, T>>(sql, p)).rows[0] ?? {})[0] as T;
const opp = async (title: string, companyId?: string) => {
  const r = await createOpportunity(db, ws, { title, signal: "confirmed_interest", signalReason: "t", companyId: companyId ?? null });
  return (r as { id: string }).id;
};

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "r38"));
  const stages = [["Oportunidade", "open"], ["Contato iniciado", "open"], ["Qualificada", "open"], ["Cotação", "open"],
    ["Proposta enviada", "open"], ["Negociação", "open"], ["Ganha", "won"], ["Perdida", "lost"]];
  for (const [i, [name, kind]] of stages.entries()) {
    await pg.query("insert into funnel_stages (workspace_id,name,position,kind) values ($1,$2,$3,$4)", [ws, name, i + 1, kind]);
  }
}, 60_000);

describe("etapas com identidade estável (R38-12)", () => {
  it("renomear não muda avanço, eventos nem regras", async () => {
    const o = await opp("renomeada");
    await moveStage(db, db, ws, o, "Perdida", "preço");
    await moveStage(db, db, ws, o, "Oportunidade");
    await pg.query("update funnel_stages set name = 'Fechando condições' where workspace_id = $1 and name = 'Negociação'", [ws]);
    await pg.query("update funnel_stages set name = 'Descartada' where workspace_id = $1 and name = 'Perdida'", [ws]);
    await pg.query("update funnel_stages set name = 'Lead bom' where workspace_id = $1 and name = 'Qualificada'", [ws]);
    expect(await advanceStage(db, db, ws, o, "Qualificada")).toBe(true);
    expect(await one("select qualified_at is not null from opportunities where id = $1", [o])).toBe(true);
    expect(await advanceStage(db, db, ws, o, "Negociação")).toBe(true);
    const stages = await ensureStages(db, ws);
    expect(canonicalStage(stageByKey(stages, "negotiation")!)).toBe("Negociação");
    const events = (await loadFunnelEvents(db, ws, { from: "2000-01-01", to: "2100-01-01", timezone: TZ })).filter((e) => e.opportunityId === o);
    expect(events.map((e) => e.stage)).toEqual(expect.arrayContaining(["negotiation", "lost", "reopened"]));
    expect(events.every((e) => e.version === FUNNEL_EVENT_VERSION)).toBe(true);
  });

  it("sem a 0061, o nome padrão continua valendo", () => {
    const stages = [{ name: "Negociação", id: "1" }];
    expect(stageByKey(stages, "negotiation")?.id).toBe("1");
    expect(canonicalStage(stages[0])).toBe("Negociação");
  });
});

describe("permissões reais (R38-06 e R38-12)", () => {
  const member = async (role: string) => {
    const id = crypto.randomUUID();
    await pg.query("insert into auth.users (id,email) values ($1,$2)", [id, `${role}-${id}@teste.invalid`]);
    await pg.query("insert into memberships (workspace_id,user_id,role) values ($1,$2,$3)", [ws, id, role]);
    return id;
  };

  it("gestor não cria experimento já em andamento nem com aprovação forjada", async () => {
    const manager = await member("commercial_manager");
    const insert = (extra: string, value: string) => asUser(pg, manager, () => pg.query(
      `insert into experiments (workspace_id,name,hypothesis,metric,variants,${extra}) values ($1,'F-${extra}','h','reply','["a","b"]',${value})`, [ws]));
    await expect(insert("status", "'running'")).rejects.toThrow("rascunho");
    await expect(insert("result", `'{"approval":{"by":"x"}}'`)).rejects.toThrow("rascunho");
  });

});

describe("materiais: robôs e entregas repetidas (R38-17)", () => {
  it("separa visita de robô e conta uma entrega por contato", async () => {
    await pg.query("insert into products (workspace_id,name,slug,published) values ($1,'Caneca','caneca',true)", [ws]);
    const id = await generate(db, ws, "gift_guide", { userId: user, siteBase: "https://radar.invalid" });
    await publish(db, ws, id, user, { facts: true, brand: true, rights: true });
    const slug = await one("select slug from materials where id = $1", [id]);
    await countVisit(db, ws, slug, new Date(), true);
    await countVisit(db, ws, slug);
    const tokens: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = await submitCapture(db, { slug: "r38", material: slug, idempotency_key: crypto.randomUUID(), name: "Caio", phone: "11988887777" });
      tokens.push((r as { token: string }).token);
    }
    await deliver(db, tokens[0], new Date(), true);
    expect(Number(await one("select count(*) from material_downloads where delivered_at is not null and workspace_id = $1", [ws]))).toBe(0);
    for (const t of tokens) await deliver(db, t);
    const row = (await report(db, ws)).bySlug.find((r) => r.slug === slug)!;
    expect(row).toMatchObject({ visits: 1, robots: 1, rawVisits: 2, delivered: 2, uniqueDelivered: 1 });
  });
});
