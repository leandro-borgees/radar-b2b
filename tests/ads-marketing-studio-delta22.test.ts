import { describe, expect, it, vi } from "vitest";
import { authorizationBlockers, monthCapEntry, monthlyCapCents, projectedMonthCents, type Authorization, type MonthSpend } from "@/modules/ads/executor";
import { indicators, lastTouch, type Lead } from "@/modules/marketing/report";
import { downloadVideo } from "@/modules/studio/video";
import { freshDb } from "./db-harness";

const auth: Authorization = {
  id: "a", connection_id: "c", campaign_id: "k", actions: ["set_budget", "resume", "pause", monthCapEntry(100_000)],
  max_daily_budget_cents: 10_000, max_changes_per_day: 3, expires_at: "2027-01-01T00:00:00Z", revoked_at: null, created_by: null,
};
const campaign = { id: "k", connection_id: "c", external_id: "1", daily_budget_cents: 2000, status: "paused" };
const month: MonthSpend = { daysInMonth: 30, campaigns: [{ id: "k", dailyCents: 2000, spentCents: 30_000, coveredDays: 20 }] };
const blockers = (action: "set_budget" | "pause" | "resume", value: number | null, m: MonthSpend | null = month) =>
  authorizationBlockers(auth, { authorizationId: "a", campaignId: "k", action, newDailyBudgetCents: value },
    { campaign, changesToday: 0, otherBudgetsCents: 0, now: new Date("2026-04-21T12:00:00Z"), month: m });

describe("teto mensal da autorização", () => {
  it("fica nas ações sem virar ação", () => {
    expect(monthlyCapCents(auth.actions)).toBe(100_000);
    expect(monthlyCapCents(["pause"])).toBeNull();
  });
  it("projeta gasto importado mais os dias sem métrica", () => {
    expect(projectedMonthCents(month, "k", 7000)).toBe(100_000);
    expect(blockers("set_budget", 7000)).toEqual([]);
    expect(blockers("set_budget", 7001)[0]).toContain("teto mensal");
  });
  it("sem métrica conta o mês inteiro; pausar nunca é bloqueado; sem leitura bloqueia o gasto", () => {
    const empty = { daysInMonth: 30, campaigns: [{ id: "k", dailyCents: 2000, spentCents: 0, coveredDays: 0 }] };
    expect(blockers("set_budget", 3334, empty)).toHaveLength(1);
    expect(blockers("resume", null, empty)).toEqual([]);
    expect(blockers("pause", null, null)).toEqual([]);
    expect(blockers("resume", null, null)).toHaveLength(1);
  });
});

describe("atribuição e dados ausentes", () => {
  const lead: Lead = { id: "1", company_id: null, contact_id: null, qualified_at: null, won_at: "2026-05-10T00:00:00Z",
    attributed_origin: { channel: "google_ads" } };
  const touch = (channel: string, occurred_at: string) => ({ opportunity_id: "1", channel, origin: {}, occurred_at });
  it("última interação vai só até a venda; sem interação mantém a primeira", () => {
    const r = lastTouch([lead, { ...lead, id: "2" }],
      [touch("phone", "2026-05-02T00:00:00Z"), touch("referral", "2026-05-05T00:00:00Z"), touch("email", "2026-05-20T00:00:00Z")]);
    expect(r.leads[0].channel_key).toBe("referral");
    expect(r.leads[1].attributed_origin).toEqual({ channel: "google_ads" });
    expect(r.untouched).toBe(1);
  });
  it("diz o que falta", () => {
    expect(indicators([lead], new Map(), null, null).gaps)
      .toEqual(["gasto não informado", "nenhum lead qualificado", "1 venda(s) sem proposta aprovada"]);
    expect(indicators([], null, 100, null).gaps).toEqual(["nenhum lead", "nenhuma venda", "sem permissão financeira"]);
  });
});

describe("download de vídeo", () => {
  const mp4 = new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70]);
  it("recusa origem local ou privada sem chamar", async () => {
    const f = vi.fn();
    for (const url of ["https://127.0.0.1/v", "https://localhost/v", "https://10.0.0.8/v", "https://u:p@exemplo.invalid/v"]) {
      await expect(downloadVideo(url, f as never)).rejects.toThrow();
    }
    expect(f).not.toHaveBeenCalled();
  });
  it("não segue redirecionamento e corta arquivo grande sem content-length", async () => {
    const f = vi.fn(async () => new Response(mp4));
    expect(await downloadVideo("https://exemplo.invalid/v", f as never)).toEqual(mp4);
    expect((f.mock.calls[0] as unknown[])[1]).toMatchObject({ redirect: "error" });
    let sent = 0;
    const big = new ReadableStream({ pull(c) { sent++; c.enqueue(new Uint8Array(1024 * 1024)); if (sent > 100) c.close(); } });
    await expect(downloadVideo("https://exemplo.invalid/v", (async () => new Response(big)) as never)).rejects.toThrow("grande");
    expect(sent).toBeLessThan(40);
  });
});

describe("migração 0025", () => {
  it("libera video/mp4 mantendo o bucket privado e o limite", async () => {
    const pg = await freshDb();
    const b = (await pg.query<{ public: boolean; file_size_limit: number; allowed_mime_types: string[] }>(
      "select public, file_size_limit, allowed_mime_types from storage.buckets where id='private-files'")).rows[0];
    expect(b.allowed_mime_types).toContain("video/mp4");
    expect([b.public, Number(b.file_size_limit)]).toEqual([false, 26214400]);
  });
});
