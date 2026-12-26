/** Recusa antes de informar conversão, limite de perguntas, etapa do funil e margem antes de desconto ou verba. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { preflightAd } from "@/modules/ads/check";
import { queueConversion } from "@/modules/ads/conversions";
import { propose } from "@/modules/ads/proposals";
import { sendConversion } from "@/modules/ads/send";
import { initialSpec } from "@/modules/ads/form";
import { askCounts } from "@/modules/attendance/rules";
import { qualifyLead } from "@/modules/attendance/service";
import { handleWebchat } from "@/modules/attendance/webchat";
import { marginOutlook } from "@/modules/kits/margin-outlook";
import { privacyUrl } from "@/modules/site/data";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, n = 0;
beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); }, 60_000);
afterEach(() => vi.unstubAllEnvs());

const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;
const rows = async <T = Record<string, string>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

async function workspace(channels: object = {}) {
  const slug = `lacuna${++n}`;
  const { ws } = await seedWorkspace(pg, slug);
  await pg.query("delete from funnel_stages where workspace_id=$1", [ws]);
  const stages = [["Oportunidade", "open"], ["Contato iniciado", "open"], ["Qualificada", "open"], ["Cotação", "open"], ["Ganha", "won"]];
  const stage: Record<string, string> = {};
  for (const [i, [name, kind]] of stages.entries()) {
    stage[name] = await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,$2,$3,$4)", [ws, name, kind, i + 1]);
  }
  await pg.query("insert into radar_settings (workspace_id,channels) values ($1,$2)", [ws, JSON.stringify(channels)]);
  return { ws, slug, stage };
}

async function lead(ws: string, stageId: string, permission = "unknown") {
  const contact = await one("insert into contacts (workspace_id,name,phone,email,source,whatsapp_permission) values ($1,'Ana',$2,$3,'t',$4)",
    [ws, `55119${String(++n).padStart(8, "0")}`, `ana${n}@x.com`, permission]);
  const opp = await one("insert into opportunities (workspace_id,stage_id,title,signal,signal_reason,contact_id,attributed_origin,qualified_at,inbound_at) values ($1,$2,'o','quote_received','t',$3,$4,now(),now())",
    [ws, stageId, contact, JSON.stringify({ channel: "google_ads", gclid: "g" })]);
  return { contact, opp, email: `ana${n}@x.com` };
}
const events = (opp: string) => rows("select status, detail from conversion_events where opportunity_id=$1", [opp]);

describe("conversões respeitam a recusa registrada", { timeout: 60_000 }, () => {
  it("quem sai entre a fila e o envio não é informado", async () => {
    const w = await workspace();
    const l = await lead(w.ws, w.stage.Qualificada);
    await queueConversion(db, { workspaceId: w.ws, opportunityId: l.opp, kind: "qualified_quote" });
    expect((await events(l.opp))[0].status).toBe("pending");
    await pg.query("insert into suppressions (workspace_id,channel,value,reason) values ($1,'email',$2,'pediu')", [w.ws, l.email]);
    vi.stubEnv("ALLOW_LIVE_CONVERSIONS", "true");
    const net = vi.fn();
    const [event] = await rows("select id from conversion_events where opportunity_id=$1", [l.opp]);
    await sendConversion(db, w.ws, event.id, net);
    expect(net).not.toHaveBeenCalled();
    expect((await events(l.opp))[0]).toMatchObject({ status: "skipped", detail: expect.stringContaining("supressão") });
  });

  it("descadastrado já entra como não enviada; a operação pode exigir marketing autorizado", async () => {
    const w = await workspace();
    const out = await lead(w.ws, w.stage.Qualificada, "opted_out");
    await queueConversion(db, { workspaceId: w.ws, opportunityId: out.opp, kind: "qualified_quote" });
    expect((await events(out.opp))[0]).toMatchObject({ status: "skipped", detail: expect.stringContaining("descadastro") });

    const strict = await workspace({ privacy: { ads_require_marketing: true } });
    const no = await lead(strict.ws, strict.stage.Qualificada);
    const yes = await lead(strict.ws, strict.stage.Qualificada, "marketing");
    for (const l of [no, yes]) await queueConversion(db, { workspaceId: strict.ws, opportunityId: l.opp, kind: "qualified_quote" });
    expect((await events(no.opp))[0]).toMatchObject({ status: "skipped", detail: expect.stringContaining("Marketing autorizado") });
    expect((await events(yes.opp))[0].status).toBe("pending");
  });

  it("política de privacidade só vira link em https", () => {
    expect(privacyUrl("https://x.com/p")).toBe("https://x.com/p");
    for (const bad of ["javascript:alert(1)", "http://x.com", "x.com", "", undefined]) expect(privacyUrl(bad)).toBeUndefined();
  });
});

describe("perguntas sem resposta", { timeout: 60_000 }, () => {
  it("pergunta duas vezes e só na mensagem seguinte passa para uma pessoa", async () => {
    const w = await workspace({ webchat: { enabled: true } });
    let token: string | undefined;
    const say = async (text: string) => {
      const r = await handleWebchat(db, { action: "send", slug: w.slug, token, messageId: crypto.randomUUID(), text }, { ip: w.slug });
      if ("error" in r) throw new Error(r.error);
      token = r.token;
      return r;
    };
    await say("Olá");
    const second = await say("Oi de novo");
    expect(second.handoff).toBe(false);
    const third = await say("E aí");
    expect(third.handoff).toBe(true);
    const asked = third.messages.filter((m) => m.from === "assistant").map((m) => m.text);
    expect(askCounts(asked).quantity).toBe(2);
    expect(await rows("select title from tasks where workspace_id=$1", [w.ws])).toEqual([{ title: expect.stringContaining("Sem resposta depois de 2 perguntas") }]);
  });
});

describe("conversa que avança aos poucos", { timeout: 60_000 }, () => {
  it("quem responde uma coisa por vez não é passado para uma pessoa", async () => {
    const w = await workspace({ webchat: { enabled: true } });
    let token: string | undefined, handoff = false;
    for (const text of ["Olá", "Quero canecas", "100 unidades"]) {
      const r = await handleWebchat(db, { action: "send", slug: w.slug, token, messageId: crypto.randomUUID(), text }, { ip: w.slug });
      if ("error" in r) throw new Error(r.error);
      token = r.token;
      handoff = r.handoff;
    }
    expect(handoff).toBe(false);
  });
});

describe("etapa acompanha a qualificação", { timeout: 60_000 }, () => {
  const complete = { product: "Caneca", quantity: "100", needed_by: "2027-03-10" };
  const run = (ws: string, opp: string, operator: object) => qualifyLead(db, ws, opp, { timezone: "America/Sao_Paulo", operator });
  const at = async (opp: string) => (await rows("select s.name from opportunities o join funnel_stages s on s.id=o.stage_id where o.id=$1", [opp]))[0].name;

  it("avança quando os dados essenciais estão completos e não rebaixa nem reabre", async () => {
    const w = await workspace();
    const fresh = await lead(w.ws, w.stage.Oportunidade);
    await run(w.ws, fresh.opp, { product: "Caneca" });
    expect(await at(fresh.opp)).toBe("Oportunidade");
    await run(w.ws, fresh.opp, complete);
    expect(await at(fresh.opp)).toBe("Qualificada");
    for (const name of ["Cotação", "Ganha"]) {
      const l = await lead(w.ws, w.stage[name]);
      await run(w.ws, l.opp, complete);
      expect(await at(l.opp)).toBe(name);
    }
  });
});

describe("margem antes de desconto ou verba", { timeout: 60_000 }, () => {
  const spec = (primaryText: string) => ({ ...initialSpec("instagram"), linkUrl: "https://exemplo.com.br", primaryText });
  const ad = (ws: string, text: string) => preflightAd(db, ws, { id: `c${++n}`, channel: "instagram", spec: spec(text) });

  it("custo desconhecido bloqueia promessa de desconto; margem conhecida limita o percentual", async () => {
    const w = await workspace();
    const product = await one("insert into products (workspace_id,slug,name,published) values ($1,'caneca','Caneca',true)", [w.ws]);
    await pg.query("insert into product_commercials (workspace_id,product_id,price_tiers) values ($1,$2,$3)",
      [w.ws, product, JSON.stringify([{ min_quantity: 10, unit_price_cents: 2000 }])]);
    expect((await marginOutlook(db, w.ws)).label).toBe("margem não informada");
    const blocked = await ad(w.ws, "Canecas com 20% de desconto");
    expect(blocked).toMatchObject({ allowed: false, result: "BLOQUEADO" });
    expect(blocked.reason).toContain("margem não informada");
    expect((await ad(w.ws, "Canecas personalizadas")).allowed).toBe(true);

    const offers = ["desconto de até 20%", "R$ 50 de desconto", "descontos para empresas", "promoção de Natal"];
    for (const offer of offers) expect((await ad(w.ws, `Canecas: ${offer}`)).result).toBe("BLOQUEADO");
    for (const plain of ["Brindes para a promoção da sua marca", "Canecas sem desconto, com qualidade"]) {
      expect((await ad(w.ws, plain)).allowed).toBe(true);
    }

    await pg.query("update product_commercials set cost_cents=900 where product_id=$1", [product]);
    expect((await ad(w.ws, "Canecas com 20% de desconto")).result).not.toBe("BLOQUEADO");
    for (const offer of offers) expect((await ad(w.ws, `Canecas: ${offer}`)).result).not.toBe("BLOQUEADO");
    expect((await ad(w.ws, "Canecas com 60% de desconto")).result).toBe("BLOQUEADO");
    expect((await ad(w.ws, "Canecas com frete grátis")).result).toBe("BLOQUEADO");
  });

  it("verba só sobe mostrando a margem, e não sobe quando ela não paga a mídia", () => {
    const metrics = Array.from({ length: 8 }, (_, i) => ({
      channel: "google_search", campaign_external_id: "1", creative_key: "", day: `2027-01-0${i + 1}`, currency: "BRL", source: "api",
      cost_cents: 1000, impressions: 500, clicks: 30,
    }));
    const input = {
      metrics: metrics as never, terms: [], leads: new Map([["1", 8]]), hasPiece: false,
      campaigns: [{ external_id: "1", channel: "google_search" as const, daily_budget_cents: 1000, spec: {}, name: "C" }],
    };
    const up = (margin?: Parameters<typeof propose>[0]["margin"]) => propose({ ...input, margin }).find((r) => r.dedupe_key === "budget:1:up");
    expect(up()?.evidence).toMatchObject({ margem: "margem não informada" });
    expect(up({ label: "x", blocked: false, losing: new Set(["1"]) })).toBeUndefined();
    expect(up({ label: "x", blocked: true, losing: new Set() })).toBeUndefined();
  });
});
