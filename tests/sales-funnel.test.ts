import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceStage } from "@/modules/crm/service";
import { DEFAULT_STAGES } from "@/modules/crm/types";
import { artReleases } from "@/modules/sales/art";

const stages = DEFAULT_STAGES.map((s, i) => ({ id: s.name, name: s.name, kind: s.kind, position: i + 1 }));
type Opts = { stage?: string; triage?: boolean; protectedAccount?: boolean; stages?: typeof stages; raced?: boolean; readError?: boolean };

function fake(o: Opts = {}) {
  const writes: { table: string; patch: unknown; filters: Record<string, unknown> }[] = [];
  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    let patch: unknown;
    const result = () => {
      if (patch) {
        writes.push({ table, patch, filters });
        return { data: o.raced ? [] : [{ id: "o1" }], error: null };
      }
      if (table === "funnel_stages") return { data: o.stages ?? stages, error: null };
      if (o.readError) return { data: null, error: { message: "falhou" } };
      return { data: { stage_id: o.stage ?? "Oportunidade", needs_triage: !!o.triage, company_id: "c1", qualified_at: null, won_at: null }, error: null };
    };
    const q = {
      select: () => q, order: () => q, single: () => q,
      eq: (k: string, v: unknown) => { filters[k] = v; return q; },
      update: (p: unknown) => { patch = p; return q; },
      insert: (p: unknown) => { patch = p; return q; },
      then: (ok: (r: unknown) => unknown) => Promise.resolve(result()).then(ok),
    };
    return q;
  };
  const db = { from, rpc: async () => ({ data: !!o.protectedAccount, error: null }) } as unknown as SupabaseClient;
  return { writes, run: (target = "Cotação") => advanceStage(db, db, "ws", "o1", target) };
}

afterEach(() => vi.restoreAllMocks());

describe("avanço automático do funil", () => {
  it("avança sem marcar qualificação, condicionado à etapa lida", async () => {
    const f = fake();
    expect(await f.run()).toBe(true);
    expect(f.writes[0].patch).toEqual({ stage_id: "Cotação", loss_reason: null });
    expect(f.writes[0].filters).toMatchObject({ workspace_id: "ws", id: "o1", stage_id: "Oportunidade" });
    expect(f.writes.map((w) => w.table)).toEqual(["opportunities", "activities"]);
  });
  it.each<[string, Opts]>([
    ["mesma etapa", { stage: "Cotação" }], ["recuo", { stage: "Negociação" }], ["ganha", { stage: "Ganha" }],
    ["perdida", { stage: "Perdida" }], ["recompra", { stage: "Recompra" }], ["triagem", { triage: true }],
    ["carteira protegida", { protectedAccount: true }], ["etapa removida", { stages: stages.filter((s) => s.name !== "Cotação") }],
  ])("não move: %s", async (_, opts) => {
    const f = fake(opts);
    expect(await f.run()).toBe(false);
    expect(f.writes).toEqual([]);
  });
  it("corrida: se a etapa mudou, não registra atividade", async () => {
    const f = fake({ raced: true });
    expect(await f.run()).toBe(false);
    expect(f.writes.map((w) => w.table)).toEqual(["opportunities"]);
  });
  it("falha não propaga", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await fake({ readError: true }).run()).toBe(false);
    expect(log).toHaveBeenCalled();
  });
});

describe("arte ligada à versão", () => {
  const item = { description: "Garrafa", variant: "Azul", engraving: "Laser", quantity: 100, unit_price_cents: 1000 };
  const other = { ...item, description: "Copo" };
  const v1 = { id: "v1", items: [item, other] };
  const releases = (items: unknown[], bound: string | null | undefined = "v1") => {
    const v2 = { id: "v2", items };
    return artReleases({ quote_version_id: bound }, v2, [v1, v2]);
  };
  it("aceita mudança de preço e de ordem", () => {
    expect(releases([{ ...other, unit_price_cents: 1 }, item])).toBe(true);
  });
  it("recusa item, gravação, variante ou quantidade diferentes", () => {
    for (const change of [{ description: "Caneca" }, { engraving: "Silk" }, { variant: "Verde" }, { quantity: 101 }]) {
      expect(releases([{ ...item, ...change }, other])).toBe(false);
    }
    expect(releases([item])).toBe(false);
  });
  it("sem ligação não libera; antes da migração mantém o comportamento atual", () => {
    expect(releases(v1.items, null)).toBe(false);
    expect(artReleases({}, { id: "v2", items: [] }, [])).toBe(true);
  });
});
