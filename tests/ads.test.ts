import { afterEach, describe, expect, it, vi } from "vitest";
import { search } from "@/modules/ads/google";
import { dedupeMetrics, parseMetricsCsv, reconcile, type Metric } from "@/modules/ads/metrics";
import { readState } from "@/modules/ads/oauth";
import { parseKeyword } from "@/modules/ads/spec";

afterEach(() => vi.unstubAllEnvs());

describe("Google Busca", () => {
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

describe("OAuth", () => {
  it("state precisa bater com cookie e workspace", () => {
    const cookie = JSON.stringify({ state: "s", workspaceId: "w", connectionId: "c" });
    expect(readState(cookie, "s", "w")?.connectionId).toBe("c");
    expect(readState(cookie, "x", "w")).toBeNull();
    expect(readState(cookie, "s", "outro")).toBeNull();
    expect(readState("{", "s", "w")).toBeNull();
  });
});
