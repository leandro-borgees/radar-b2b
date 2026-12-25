import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { eventId, googleIngest, metaEvent, route, withinWindow } from "@/modules/ads/conversion-payloads";
import { encrypt } from "@/lib/crypto";
import { queueConversion } from "@/modules/ads/conversions";
import { initialSpec, specFromForm } from "@/modules/ads/form";
import { publishBlockers, type CampaignRow } from "@/modules/ads/gate";
import { campaignOperations, search } from "@/modules/ads/google";
import { adSetParams, publishInstagram } from "@/modules/ads/meta";
import { dedupeMetrics, parseMetricsCsv, reconcile, type Metric } from "@/modules/ads/metrics";
import { readState } from "@/modules/ads/oauth";
import { effectiveViolations, instagramViolations } from "@/modules/ads/placements";
import { sendConversion } from "@/modules/ads/send";
import { instagramSpecSchema, parseKeyword, specHash, validateCampaign, type GoogleSpec } from "@/modules/ads/spec";

afterEach(() => vi.unstubAllEnvs());

const ig = instagramSpecSchema.parse({
  ...initialSpec("instagram"), linkUrl: "https://exemplo.com.br", primaryText: "Garrafas", imageHash: "abc",
});

describe("posicionamento", () => {
  const good = { publisher_platforms: ["instagram"], instagram_positions: ["stream", "story", "reels"] };
  it("aceita somente Instagram em feed, stories e reels", () => expect(instagramViolations(good)).toEqual([]));
  it.each([
    ["sem plataforma (automático)", { instagram_positions: ["stream"] }],
    ["com facebook", { ...good, publisher_platforms: ["instagram", "facebook"] }],
    ["messenger", { ...good, publisher_platforms: ["messenger"] }],
    ["audience network", { ...good, publisher_platforms: ["audience_network"] }],
    ["sem posições", { publisher_platforms: ["instagram"] }],
    ["explore", { ...good, instagram_positions: ["explore"] }],
    ["posições do facebook", { ...good, facebook_positions: ["feed"] }],
    ["soft opt out", { ...good, placement_soft_opt_out: {} }],
  ])("bloqueia %s", (_n, t) => expect(instagramViolations(t).length).toBeGreaterThan(0));
  it("rascunho sem posicionamento explícito é inválido", () => {
    const { publisher_platforms, ...rest } = ig;
    void publisher_platforms;
    expect(validateCampaign({ channel: "instagram", daily_budget_cents: 1000, spec: rest }).length).toBeGreaterThan(0);
  });
  it("effective_* ausente ou fora do permitido reprova", () => {
    expect(effectiveViolations({ targeting: good }).length).toBe(2);
    expect(effectiveViolations({ effective_publisher_platforms: ["instagram"], effective_instagram_positions: ["reels"] })).toEqual([]);
    expect(effectiveViolations({ effective_publisher_platforms: ["instagram", "facebook"], effective_instagram_positions: ["reels"] }).length).toBe(1);
  });
  it("bloqueia clique para WhatsApp explicando", () =>
    expect(validateCampaign({ channel: "instagram", daily_budget_cents: 1, spec: { ...ig, destination: "whatsapp" } }).join())
      .toContain("não foi confirmado"));
  it("formulário fixa a plataforma e descarta posições desconhecidas", () => {
    const f = new FormData();
    f.append("publisher_platforms", "facebook");
    f.append("positions", "reels");
    f.append("positions", "explore");
    expect(specFromForm("instagram", f)).toMatchObject({ publisher_platforms: ["instagram"], instagram_positions: ["reels"] });
  });
  it("recusa da Meta não acrescenta facebook e interrompe antes do anúncio", async () => {
    const bodies: string[] = [];
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body));
      if (String(url).endsWith("/adsets")) return Response.json({ error: { message: "must include facebook" } }, { status: 400 });
      return Response.json(String(init?.body).includes("validate_only") ? { success: true } : { id: "1" });
    });
    await expect(publishInstagram(f, "t", {
      accountId: "9", pageId: "p", instagramUserId: "i", name: "n", dailyBudgetCents: 1000, spec: ig,
    }, { hash: "h" }, async () => {})).rejects.toThrow("só com Instagram");
    expect(bodies).toHaveLength(3);
    expect(bodies.join()).not.toContain("facebook");
  });
  it("não cria anúncio sem confirmar o posicionamento efetivo", async () => {
    const urls: string[] = [];
    const f = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      return Response.json({ id: "1", targeting: {} });
    });
    await expect(publishInstagram(f, "t", {
      accountId: "9", pageId: "p", instagramUserId: "i", name: "n", dailyBudgetCents: 1000, spec: ig,
    }, { hash: "h" }, async () => {})).rejects.toThrow("efetivo");
    expect(urls.some((u) => u.endsWith("/ads") || u.endsWith("/adcreatives"))).toBe(false);
  });
  it("conjunto nasce pausado com verba em centavos", () =>
    expect(adSetParams("x", "1", 1500, ig)).toMatchObject({ status: "PAUSED", daily_budget: "1500" }));
});

const base: CampaignRow = {
  id: "c", channel: "instagram", name: "n", connection_id: "k", daily_budget_cents: 1000, spec: ig, status: "approved",
  spec_hash: null, approved_hash: null, approved_by: "u", approved_at: "2026-12-20T00:00:00Z", external_id: null,
  effective_config: null, last_error: null,
};
const approved = { ...base, approved_hash: specHash(base) };
const live = { liveAds: true, connectionStatus: "connected", approverIsOwner: true };

describe("aprovação de verba", () => {
  it("hash não depende da ordem das chaves", () => {
    const shuffled = Object.fromEntries(Object.entries(ig).reverse());
    expect(specHash({ ...base, spec: shuffled })).toBe(specHash(base));
  });
  it.each([{ daily_budget_cents: 2000 }, { connection_id: "outra" }, { name: "x" }, { spec: { ...ig, primaryText: "y" } }])(
    "mudança %o invalida", (patch) => expect(publishBlockers({ ...approved, ...patch }, live).join()).toContain("aprovação"));
  it("libera só com todas as condições", () => {
    expect(publishBlockers(approved, live)).toEqual([]);
    for (const ctx of [{ liveAds: false }, { connectionStatus: "demo" }, { approverIsOwner: false }])
      expect(publishBlockers(approved, { ...live, ...ctx })).toHaveLength(1);
    expect(publishBlockers({ ...approved, external_id: "1" }, live)).toHaveLength(1);
    expect(publishBlockers({ ...approved, status: "publishing" }, live)).toHaveLength(1);
  });
});

describe("Google Busca", () => {
  const spec: GoogleSpec = {
    geoTargetIds: ["2076"], languageId: "1014", searchPartners: false, cpcBidCents: 250, negatives: ["grátis"],
    adGroups: [{ name: "g", keywords: ['"squeeze personalizado em atacado"'], negatives: [], finalUrl: "https://x.com.br",
      path1: "", path2: "", headlines: ["a", "b", "c"], descriptions: ["d", "e"] }],
  };
  it("monta operações pausadas, sem Display", () => {
    const ops = campaignOperations("123-456", "n", 5000, spec);
    expect(ops[0]).toMatchObject({ campaignBudgetOperation: { create: { amountMicros: "50000000" } } });
    expect(ops[1]).toMatchObject({ campaignOperation: { create: {
      status: "PAUSED", advertisingChannelType: "SEARCH", networkSettings: { targetContentNetwork: false },
    } } });
    expect(JSON.stringify(ops)).toContain('"negative":true');
    expect(JSON.stringify(ops)).toContain("customers/123456/adGroups/-3");
  });
  it("valida limites do anúncio e exige localização", () => {
    const check = (s: GoogleSpec) => validateCampaign({ channel: "google_search", daily_budget_cents: 1, spec: s });
    expect(check(spec)).toEqual([]);
    expect(check({ ...spec, geoTargetIds: [] })).toHaveLength(1);
    expect(check({ ...spec, adGroups: [{ ...spec.adGroups[0], headlines: ["a".repeat(31), "b"] }] })).toHaveLength(2);
  });
  it("interpreta correspondência", () => {
    expect(parseKeyword("[a b]")).toEqual({ text: "a b", matchType: "EXACT" });
    expect(parseKeyword("a b").matchType).toBe("BROAD");
  });
  it("pagina a consulta", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(Response.json({ results: [1], nextPageToken: "n" }))
      .mockResolvedValueOnce(Response.json({ results: [2] }));
    expect(await search(f, { accessToken: "t" }, "1", "q")).toEqual([1, 2]);
    expect(String(f.mock.calls[1][1].body)).toContain('"pageToken":"n"');
  });
});

describe("métricas", () => {
  const m: Metric = { channel: "google_search", campaign_external_id: "1", creative_key: "a", day: "2026-12-01",
    currency: "BRL", timezone: "America/Sao_Paulo", cost_cents: 100, impressions: 10, clicks: 1, source: "api" };
  it("não duplica a mesma chave", () => expect(dedupeMetrics([m, { ...m, cost_cents: 120 }])).toEqual([{ ...m, cost_cents: 120 }]));
  it("reconcilia a diferença entre campanha e anúncios", () => {
    const r = reconcile([m], [{ ...m, creative_key: "", cost_cents: 150, impressions: 12, clicks: 1 }]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[1]).toMatchObject({ creative_key: "", cost_cents: 50, impressions: 2, clicks: 0 });
    expect(reconcile([m], [{ ...m, creative_key: "", cost_cents: 50 }]).divergences).toHaveLength(1);
  });
  it("lê CSV brasileiro e rejeita linha inválida", () => {
    const opts = { channel: "instagram" as const, currency: "BRL", timezone: "America/Sao_Paulo" };
    const r = parseMetricsCsv('Data;campanha_id;Custo;Impressões;Cliques\n01/12/2026;9;"1.234,56";10;2\n31/02/2026;9;1;1;1', opts);
    expect(r.rows).toEqual([expect.objectContaining({ day: "2026-12-01", cost_cents: 123456, source: "file" })]);
    expect(r.errors).toHaveLength(1);
  });
});

describe("conversões", () => {
  const seen = "2026-12-01T00:00:00Z";
  it("escolhe o provedor pela origem com identificador", () => {
    expect(route({ channel: "site", gclid: "g" }, seen)?.provider).toBe("google");
    expect(route({ channel: "whatsapp", ctwa_clid: "c" }, seen)?.identifier?.type).toBe("ctwa_clid");
    expect(route({ channel: "instagram_ads", fbclid: "f" }, seen)?.identifier?.value).toBe(`fb.1.${Date.parse(seen)}.f`);
    expect(route({ channel: "site", fbclid: "f" }, seen)).toBeNull();
    expect(route({ channel: "google_ads" }, seen)?.reason).toBeTruthy();
    expect(route({ channel: "manual" }, seen)).toBeNull();
  });
  it("tem event_id estável e janela por provedor", () => {
    expect(eventId("w", "o", "sale_won")).toBe(eventId("w", "o", "sale_won"));
    expect(eventId("w", "o", "sale_won")).not.toBe(eventId("w", "o", "qualified_quote"));
    const now = Date.parse("2026-12-20T00:00:00Z");
    expect(withinWindow("meta", "2026-12-12T00:00:00Z", now)).toBe(false);
    expect(withinWindow("google", "2026-12-12T00:00:00Z", now)).toBe(true);
  });
  const event = { event_id: "e1", kind: "sale_won" as const, value_cents: 12345, occurred_at: seen };
  it("monta payloads sem dados pessoais", () => {
    const g = googleIngest({ ...event, payload: { currency: "BRL", identifier: { type: "gclid", value: "g" } } },
      { customerId: "1-2", conversionActionId: "77" });
    expect(g.events[0]).toMatchObject({ adIdentifiers: { gclid: "g" }, transactionId: "e1", conversionValue: 123.45 });
    const m = metaEvent({ ...event, payload: { currency: "BRL", identifier: { type: "ctwa_clid", value: "c" } } }, "waba");
    expect(m).toMatchObject({ event_name: "Purchase", event_id: "e1", action_source: "business_messaging" });
    expect(JSON.stringify([g, m])).not.toMatch(/"(em|ph|userData)"/);
  });

  /** Banco em memória mínimo para o fluxo de fila e envio. */
  function fakeDb(tables: Record<string, Record<string, unknown>[]>) {
    const writes: { table: string; op: string; row: Record<string, unknown> }[] = [];
    const from = (table: string) => {
      let rows = tables[table] ?? [];
      const q: Record<string, unknown> = {
        select: () => q, order: () => q, limit: () => q, in: () => q, is: () => q,
        eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        upsert: async (row: Record<string, unknown>) => { writes.push({ table, op: "upsert", row }); return { error: null }; },
        update: (row: Record<string, unknown>) => { writes.push({ table, op: "update", row }); return q; },
        then: (ok: (v: unknown) => unknown) => ok({ data: rows, error: null }),
      };
      return q;
    };
    return { db: { from } as unknown as SupabaseClient, writes };
  }
  const opp = (origin: unknown, extra = {}) => ({
    workspace_id: "w", id: "o", attributed_origin: origin, qualified_at: new Date().toISOString(), won_at: null,
    created_at: seen, ...extra,
  });
  const input = { workspaceId: "w", opportunityId: "o", kind: "qualified_quote" as const };

  it("enfileira uma vez, ignora etapa não atingida e registra skipped com motivo", async () => {
    const a = fakeDb({ opportunities: [opp({ channel: "google_ads", gclid: "g" })] });
    await queueConversion(a.db, input);
    expect(a.writes[0].row).toMatchObject({ status: "pending", provider: "google", event_id: eventId("w", "o", "qualified_quote") });
    await queueConversion(a.db, { ...input, kind: "sale_won" });
    expect(a.writes).toHaveLength(1);

    const b = fakeDb({
      opportunities: [opp({ channel: "google_ads", gclid: "g" })],
      conversion_events: [{ workspace_id: "w", opportunity_id: "o", kind: "qualified_quote", id: "1", status: "accepted" }],
    });
    await queueConversion(b.db, input);
    expect(b.writes).toEqual([]);

    const c = fakeDb({ opportunities: [opp({ channel: "instagram_ads" })] });
    await queueConversion(c.db, input);
    expect(c.writes[0].row).toMatchObject({ status: "skipped", provider: "meta" });
    expect(c.writes[0].row.detail).toBeTruthy();
  });

  it("com duas contas usa a da origem e nunca troca quando ela está com erro", async () => {
    vi.stubEnv("ALLOW_LIVE_CONVERSIONS", "true");
    const connections = ["a", "b"].map((id) => ({ id, workspace_id: "w", provider: "google_ads", status: id === "a" ? "connected" : "error", config: {} }));
    const q = fakeDb({ opportunities: [opp({ channel: "google_ads", gclid: "g", connection_id: "b" })], connections });
    await queueConversion(q.db, input);
    expect(q.writes[0].row.payload).toMatchObject({ connectionId: "b" });

    const row = {
      workspace_id: "w", id: "1", opportunity_id: "o", status: "pending", provider: "google", kind: "qualified_quote",
      occurred_at: new Date().toISOString(), payload: { currency: "BRL", identifier: { type: "gclid", value: "g" }, connectionId: "b" },
    };
    const f = vi.fn();
    const send = fakeDb({ conversion_events: [row], connections });
    await sendConversion(send.db, "w", "1", f);
    expect(f).not.toHaveBeenCalled();
    expect(send.writes[0].row.detail).toContain("Aguardando");

    const unknown = fakeDb({ opportunities: [opp({ channel: "google_ads", gclid: "g" })], connections });
    await queueConversion(unknown.db, input);
    expect(unknown.writes[0].row).toMatchObject({ status: "pending" });
    expect((unknown.writes[0].row.payload as Record<string, unknown>).connectionId).toBeUndefined();
    const ambiguous = fakeDb({ conversion_events: [{ ...row, payload: { currency: "BRL", identifier: row.payload.identifier } }], connections,
      opportunities: [opp({ channel: "google_ads", gclid: "g" })] });
    await sendConversion(ambiguous.db, "w", "1", f);
    expect(f).not.toHaveBeenCalled();
    expect(ambiguous.writes[0].row.detail).toContain("mais de uma conta");
  });

  it("nunca lança para o CRM quando o banco falha", async () => {
    const q: Record<string, unknown> = {
      select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: { message: "fora do ar" } }),
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(queueConversion({ from: () => q } as unknown as SupabaseClient, input)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it.each([["erro 500", async () => Response.json({}, { status: 500 })], ["timeout", async () => { throw new Error("timeout"); }]])(
    "Meta com %s não é reenviado", async (_n, reply) => {
      vi.stubEnv("ALLOW_LIVE_CONVERSIONS", "true");
      vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
      const row = {
        workspace_id: "w", id: "1", status: "pending", provider: "meta", kind: "qualified_quote", event_id: "e",
        value_cents: null, occurred_at: new Date().toISOString(),
        payload: { currency: "BRL", identifier: { type: "fbc", value: "fb.1.1.x" } } as Record<string, unknown>,
      };
      const { db, writes } = fakeDb({
        conversion_events: [row],
        connections: [{ id: "k", workspace_id: "w", provider: "instagram_ads", status: "connected", config: { datasetId: "5" } }],
        connection_secrets: [{ connection_id: "k", ciphertext: encrypt(JSON.stringify({ access_token: "t" })) }],
      });
      const f = vi.fn(reply);
      await sendConversion(db, "w", "1", f);
      row.payload = writes[0].row.payload as Record<string, unknown>;
      expect(row.payload.attemptedAt).toBeTruthy();
      await sendConversion(db, "w", "1", f);
      expect(f).toHaveBeenCalledOnce();
      expect(writes.at(-1)!.row.detail).toContain("não reenviado");
    });

  it("sem ALLOW_LIVE_CONVERSIONS não chama o provedor nem marca aceito", async () => {
    vi.stubEnv("ALLOW_LIVE_CONVERSIONS", "false");
    const { db, writes } = fakeDb({ conversion_events: [{ workspace_id: "w", id: "1", status: "pending", payload: {} }] });
    const f = vi.fn();
    await sendConversion(db, "w", "1", f);
    expect(f).not.toHaveBeenCalled();
    expect(writes[0].row.status).toBeUndefined();
    expect(writes[0].row.detail).toContain("SIMULAÇÃO");
  });
});

describe("OAuth", () => {
  it("state precisa bater com cookie e workspace", () => {
    const cookie = JSON.stringify({ state: "s", workspaceId: "w", connectionId: "c" });
    expect(readState(cookie, "s", "w")?.connectionId).toBe("c");
    expect(readState(cookie, "x", "w")).toBeNull();
    expect(readState(cookie, "s", "outro")).toBeNull();
    expect(readState("{", "s", "w")).toBeNull();
  });
});
