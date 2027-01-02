import { describe, expect, it } from "vitest";
import { classOf, computeScore, weights, type ScoreInput } from "@/modules/scoring/score";
import { recalculate } from "@/modules/scoring/service";
import { inboundSince, slaDueAt, slaState } from "@/modules/scoring/sla";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const TZ = "America/Sao_Paulo", today = "2027-01-04";
const input = (o: Partial<ScoreInput> = {}): ScoreInput => ({
  signal: "quote_received", signalQuality: "high", segment: null, city: null, state: null, zone: null, neighborhood: null,
  enrichmentStatus: "pending", desiredDelivery: null, eventStart: null, viabilityNote: null, estimatedValueCents: null,
  contacts: [], blocks: [], ...o,
});
const settings = { segments: ["Imobiliária"], regions: ["São Paulo"], priority_zones: ["Leste"], target_ticket_cents: 100_000 };
const full = input({
  segment: "imobiliaria", city: "São Paulo", desiredDelivery: "2027-03-01", estimatedValueCents: 200_000,
  contacts: [{ email: "a@b.com", phone: "5511999990000", whatsapp_permission: "unknown", kind: "decision_maker" }],
});

describe("lead score", () => {
  it("chega a 100 com tudo conhecido e favorável", () => {
    expect(computeScore(full, settings, {}, today)).toMatchObject({ score: 100, scoreClass: "A", coverage: 100, blocks: [] });
  });
  it("desconhecido não soma, reduz a cobertura e é diferente de zero confirmado", () => {
    const unknown = computeScore(input(), {}, {}, today);
    // Score é sobre o que é CONHECIDO (aqui só intenção, no máximo): 100, não 30 — critério sem
    // dado não entra no denominador. Cobertura (30%) é o termômetro de "quanto falta apurar".
    expect(unknown).toMatchObject({ score: 100, coverage: 30, scoreClass: "A" });
    expect(unknown.lines.filter((l) => l.points === null)).toHaveLength(5);
    const zero = computeScore(input({ segment: "Padaria", enrichmentStatus: "not_found" }), { segments: ["Imobiliária"] }, {}, today);
    expect(zero.lines.find((l) => l.key === "icp")?.points).toBe(0);
    expect(zero.lines.find((l) => l.key === "contact")?.points).toBe(0);
    // Aqui tem zero CONFIRMADO (icp e contato não atendem) junto do conhecido: isso sim derruba o score.
    expect(zero).toMatchObject({ score: 46, coverage: 65 });
  });
  it("oportunidade com intenção de compra confirmada recebe prioridade alta mesmo sem contato apurado", () => {
    // Pedido do dono: empresa procurando fornecedores agora não pode cair para B/C só por falta
    // de telefone/WhatsApp/e-mail — o contato ainda não pesquisado é null (ver teste acima), não zero.
    const r = computeScore(input({ signal: "quote_received", signalQuality: "high" }), {}, {}, today);
    expect(r.scoreClass).toBe("A");
    expect(r.lines.find((l) => l.key === "contact")?.points).toBeNull();
  });
  it("bloqueios têm precedência sobre a pontuação", () => {
    for (const o of [{ blocks: ["Contato pediu descadastro"] }, { viabilityNote: "Inviável: sem prazo" }, { desiredDelivery: "2027-01-01" }]) {
      const r = computeScore({ ...full, ...o }, settings, {}, today);
      expect(r.scoreClass).toBeNull();
      expect(r.blocks.length).toBeGreaterThan(0);
    }
  });
  it("usa os pesos configurados e ignora valores inválidos", () => {
    expect(weights({ intent: 60, icp: -1 })).toMatchObject({ intent: 60, icp: 20 });
    expect(computeScore(input(), { score_weights: { intent: 100, icp: 0, timing: 0, value: 0, contact: 0, region: 0 } }, {}, today).score).toBe(100);
    expect([classOf(75), classOf(74), classOf(50), classOf(49)]).toEqual(["A", "B", "B", "C"]);
  });
  it("prazo menor que o ciclo zera o critério", () => {
    const r = computeScore({ ...full, desiredDelivery: "2027-01-10" }, settings, {}, today);
    expect(r.lines.find((l) => l.key === "timing")?.points).toBe(0);
  });
});

describe("SLA de inbound", () => {
  // 2027-01-04 é segunda-feira; São Paulo = UTC-3.
  it("conta 15 minutos só em expediente", () => {
    expect(slaDueAt("2027-01-04T13:00:00.000Z", TZ)).toBe("2027-01-04T13:15:00.000Z");
    expect(slaDueAt("2027-01-04T10:00:00.000Z", TZ)).toBe("2027-01-04T12:15:00.000Z");
    expect(slaDueAt("2027-01-04T20:50:00.000Z", TZ)).toBe("2027-01-05T12:05:00.000Z");
    expect(slaDueAt("2027-01-02T15:00:00.000Z", TZ)).toBe("2027-01-04T12:15:00.000Z");
  });
  it("classifica o atendimento", () => {
    const since = "2027-01-04T13:00:00.000Z";
    expect(slaState(since, null, TZ, new Date("2027-01-04T13:10:00Z"))).toBe("pending");
    expect(slaState(since, null, TZ, new Date("2027-01-04T13:20:00Z"))).toBe("overdue");
    expect(slaState(since, "2027-01-04T13:05:00.000Z", TZ)).toBe("met");
    expect(slaState(since, "2027-01-04T14:00:00.000Z", TZ)).toBe("late");
  });
  it("reconhece a origem inbound", () => {
    const o = { signal: "observed_participation", created_at: "x" };
    expect(inboundSince(o)).toBeNull();
    expect(inboundSince({ ...o, signal: "confirmed_interest", dedupe_key: "ad_lead:meta:1" })).toBe("x");
    expect(inboundSince({ ...o, signal: "public_request", first_origin: { channel: "manual" } })).toBeNull();
  });
});

describe("recálculo", () => {
  it("grava score, cobertura e bloqueio por supressão", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "score");
    const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql + " returning id", p)).rows[0].id;
    const stage = await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Oportunidade','open',1)", [ws]);
    const contact = await one("insert into contacts (workspace_id,name,email,source) values ($1,'Ana','Ana@x.com','teste')", [ws]);
    const a = await one("insert into opportunities (workspace_id,stage_id,title,signal,signal_reason) values ($1,$2,'a','quote_received','r')", [ws, stage]);
    const b = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id) values ($1,$2,'b','r',$3)", [ws, stage, contact]);
    await pg.query("insert into suppressions (workspace_id,channel,value,reason) values ($1,'any','ana@x.com','pediu')", [ws]);
    expect(await recalculate(pgClient(pg), ws)).toBe(2);
    const rows = (await pg.query<{ id: string; score_class: string | null; score_coverage: number; score_detail: { blocks: string[] } }>(
      "select id,score_class,score_coverage,score_detail from opportunities")).rows;
    // Só intenção (qualidade média) conhecida: score sobre o conhecido dá A, não C — coverage (30%) é quem mostra que falta apurar o resto.
    expect(rows.find((r) => r.id === a)).toMatchObject({ score_class: "A", score_coverage: 30 });
    expect(rows.find((r) => r.id === b)?.score_class).toBeNull();
    expect(rows.find((r) => r.id === b)?.score_detail.blocks[0]).toContain("supressão");
  }, 60_000);
});
