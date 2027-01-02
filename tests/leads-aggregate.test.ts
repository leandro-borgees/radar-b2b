import { describe, expect, it } from "vitest";
import { clusters, counters, type Lead } from "@/modules/leads/aggregate";

const now = new Date("2027-06-10T00:00:00.000Z");
const lead = (over: Partial<Lead>): Lead => ({
  id: "x", createdAt: "2027-06-01T00:00:00.000Z", state: "novo", tier: "sem_contato",
  segment: "Ramo não informado", sizeBand: null, proximity: null, eventId: null, eventName: null, ...over,
});

describe("contadores reconciliam com o total", () => {
  it("pode_abordar + tem_sem_permissao + sem_contato = total", () => {
    const leads = [lead({ tier: "pode_abordar" }), lead({ tier: "tem_sem_permissao" }), lead({ tier: "sem_contato" }), lead({ tier: "sem_contato" })];
    const k = counters(leads, now);
    const sum = k.tiers.reduce((s, t) => s + t.value, 0);
    expect(sum).toBe(k.total);
    expect(k.total).toBe(4);
  });
});

describe("clusters: 'não informado' sozinho vira aviso, não dado", () => {
  it("quando todo mundo é 'Ramo não informado', segmentoVazio fica true", () => {
    const g = clusters([lead({}), lead({})]);
    expect(g.segmentoVazio).toBe(true);
  });
  it("com pelo menos um ramo real, segmentoVazio fica false", () => {
    const g = clusters([lead({ segment: "Indústrias" }), lead({})]);
    expect(g.segmentoVazio).toBe(false);
  });
});
