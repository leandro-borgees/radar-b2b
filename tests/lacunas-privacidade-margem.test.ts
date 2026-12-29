/** Margem antes de verba (R3-04). */
import { describe, expect, it } from "vitest";
import { propose } from "@/modules/ads/proposals";

describe("margem antes de desconto ou verba", () => {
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
