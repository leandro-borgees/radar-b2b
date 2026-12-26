import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const conn = vi.hoisted(() => ({ provider: "google_ads", currency: "BRL" }));
vi.mock("@/modules/ads/connections", () => ({
  getConnection: async () => ({ id: "c", status: "connected", provider: conn.provider, external_account_id: "123-456", config: { currency: conn.currency } }),
  googleAuth: async () => ({ accessToken: "g" }),
  metaToken: async () => "m",
}));

import { providerAdapter, reached } from "@/modules/ads/adapter";

const db = {} as SupabaseClient;
const target = { connectionId: "c", externalId: "900" };
const budget = { action: "set_budget" as const, newDailyBudgetCents: 3000 };
const pause = { action: "pause" as const, newDailyBudgetCents: null };
const resume = { action: "resume" as const, newDailyBudgetCents: null };

type Sent = { url: string; body: string };
const http = (answer: (url: string, body: string) => unknown) => {
  const sent: Sent[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    sent.push({ url: String(url), body });
    return Response.json(answer(String(url), body));
  }) as typeof fetch;
  return { f, sent };
};

describe("Google Ads", () => {
  const row = (extra = {}) => ({ results: [{
    campaign: { resourceName: "customers/123456/campaigns/900", status: "PAUSED" },
    campaignBudget: { resourceName: "customers/123456/campaignBudgets/7", amountMicros: "20000000", ...extra },
  }] });
  const api = (extra = {}) => http((url) => (url.endsWith(":search") ? row(extra) : {}));

  it("lê estado e verba e altera a verba pelo campaignBudget, validando antes", async () => {
    conn.provider = "google_ads";
    const { f, sent } = api();
    const a = providerAdapter(db, "ws", f);
    expect(await a.read(target, budget)).toMatchObject({ status: "paused", budgetCents: 2000, blockers: [] });
    await a.write(target, budget);
    const writes = sent.filter((s) => s.url.endsWith("googleAds:mutate")).map((s) => JSON.parse(s.body));
    expect(writes.map((w) => w.validateOnly)).toEqual([true, false]);
    expect(writes[1].mutateOperations).toEqual([{ campaignBudgetOperation: {
      update: { resourceName: "customers/123456/campaignBudgets/7", amountMicros: "30000000" }, updateMask: "amount_micros",
    } }]);
  });
  it("reativar muda só o status", async () => {
    const { f, sent } = api();
    const a = providerAdapter(db, "ws", f);
    await a.read(target, resume);
    await a.write(target, resume);
    expect(JSON.parse(sent.at(-1)!.body).mutateOperations[0].campaignOperation)
      .toEqual({ update: { resourceName: "customers/123456/campaigns/900", status: "ENABLED" }, updateMask: "status" });
  });
  it("verba compartilhada bloqueia mudança de verba", async () => {
    const a = providerAdapter(db, "ws", api({ explicitlyShared: true }).f);
    expect((await a.read(target, budget)).blockers).toHaveLength(1);
    expect((await a.read(target, pause)).blockers).toEqual([]);
  });
  it("moeda diferente de BRL ou campanha ausente não passam", async () => {
    conn.currency = "USD";
    await expect(providerAdapter(db, "ws", api().f).read(target, pause)).rejects.toThrow("BRL");
    conn.currency = "BRL";
    await expect(providerAdapter(db, "ws", http(() => ({ results: [] })).f).read(target, pause)).rejects.toThrow("não encontrada");
  });
  it("write sem read não envia", async () => {
    await expect(providerAdapter(db, "ws", api().f).write(target, pause)).rejects.toThrow("não lido");
  });
});

describe("Meta", () => {
  const ig = { effective_publisher_platforms: ["instagram"], effective_instagram_positions: ["reels"] };
  const api = (adsets: unknown[], campaign: object = {}) => http((url, body) => {
    if (url.includes("/adsets?")) return { data: adsets };
    if (body) return { success: true };
    return { account_id: "123456", status: "PAUSED", ...campaign };
  });
  const adset = (id: string, extra = {}) => ({ id, status: "PAUSED", daily_budget: "2000", targeting: ig, ...extra });

  it("altera a verba no conjunto único e o status na campanha", async () => {
    conn.provider = "instagram_ads";
    const { f, sent } = api([adset("55")]);
    const a = providerAdapter(db, "ws", f);
    expect(await a.read(target, budget)).toMatchObject({ status: "paused", budgetCents: 2000, blockers: [] });
    await a.write(target, budget);
    expect(sent.at(-1)!).toMatchObject({ url: expect.stringMatching(/\/55$/), body: "daily_budget=3000" });
    await a.write(target, pause);
    expect(sent.at(-1)!).toMatchObject({ url: expect.stringMatching(/\/900$/), body: "status=PAUSED" });
  });
  it("dois conjuntos: não altera verba, mas soma para conferir a reativação", async () => {
    const a = providerAdapter(db, "ws", api([adset("1"), adset("2")]).f);
    expect((await a.read(target, budget)).blockers).toHaveLength(1);
    const state = await a.read(target, resume);
    expect(state).toMatchObject({ budgetCents: 4000, blockers: [] });
    expect(state.notice).toContain("conjunto pausado");
  });
  it("não reativa com posicionamento fora do Instagram nem campanha de outra conta", async () => {
    const out = adset("1", { targeting: { ...ig, effective_publisher_platforms: ["instagram", "facebook"] } });
    expect((await providerAdapter(db, "ws", api([out]).f).read(target, resume)).blockers.length).toBeGreaterThan(0);
    await expect(providerAdapter(db, "ws", api([], { account_id: "999" }).f).read(target, pause)).rejects.toThrow("não pertence");
  });
  it("success false é erro", async () => {
    const a = providerAdapter(db, "ws", http((url, body) =>
      url.includes("/adsets?") ? { data: [] } : body ? { success: false } : { account_id: "123456", status: "ACTIVE" }).f);
    await a.read(target, pause);
    await expect(a.write(target, pause)).rejects.toThrow("não confirmou");
  });
});

it("reached compara o que foi pedido", () => {
  const s = { status: "paused" as const, budgetCents: 3000, blockers: [] };
  expect([reached(s, pause), reached(s, resume), reached(s, budget)]).toEqual([true, false, true]);
});
