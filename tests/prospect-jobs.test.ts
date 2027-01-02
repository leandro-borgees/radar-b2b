import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import * as formatModule from "@/lib/format";
import type { Job } from "@/lib/jobs";
import * as discoverModule from "@/modules/prospecting/discover";
import { dailyKey, jobs, KIND } from "@/modules/prospecting/jobs";

const job = (): Job => ({ id: "j", workspace_id: "w1", kind: KIND, payload: {}, attempts: 1, max_attempts: 5 });

describe("job de captação automática", () => {
  it("roda os alvos ativos do workspace e atualiza last_run_at só dos tentados", async () => {
    const updated: { ids: string[]; row: Record<string, unknown> }[] = [];
    vi.spyOn(discoverModule, "discoverDaily").mockResolvedValue({ created: 1, errors: [], attempted: ["t1"] });
    const db = {
      from: (table: string) => {
        if (table === "prospect_targets") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => Promise.resolve({ data: [{ id: "t1", cnae: "6201501", uf: "SP", city: "São Paulo", priority: "A", weight: 10, segment: "Tecnologia" }], error: null }),
                }),
              }),
            }),
            update: (row: Record<string, unknown>) => ({ in: (_col: string, ids: string[]) => { updated.push({ ids, row }); return Promise.resolve({ error: null }); } }),
          };
        }
        throw new Error(`tabela inesperada: ${table}`);
      },
    } as unknown as SupabaseClient;

    await jobs.handlers[KIND](job(), db);

    expect(updated).toHaveLength(1);
    expect(updated[0].ids).toEqual(["t1"]);
    expect(updated[0].row).toHaveProperty("last_run_at");
  });

  it("não atualiza nada quando nenhum alvo foi tentado", async () => {
    vi.spyOn(discoverModule, "discoverDaily").mockResolvedValue({ created: 0, errors: [], attempted: [] });
    let updateCalled = false;
    const db = {
      from: () => ({
        select: () => ({ eq: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [], error: null }) }) }) }),
        update: () => { updateCalled = true; return { in: () => Promise.resolve({ error: null }) }; },
      }),
    } as unknown as SupabaseClient;

    await jobs.handlers[KIND](job(), db);
    expect(updateCalled).toBe(false);
  });

  it("dedupeKey é por workspace e dia", () => {
    expect(dailyKey("w1", "2026-12-29")).toBe("prospect:w1:2026-12-29");
  });

  it("não agenda antes das 07h", async () => {
    vi.spyOn(formatModule, "hour").mockReturnValue(6);
    let fromCalled = false;
    const db = { from: () => { fromCalled = true; return {}; } } as unknown as SupabaseClient;

    await jobs.schedule?.(db);

    expect(fromCalled).toBe(false);
  });

  it("agenda a partir das 07h", async () => {
    vi.spyOn(formatModule, "hour").mockReturnValue(7);
    let fromCalled = false;
    const db = {
      from: () => {
        fromCalled = true;
        return { select: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }) };
      },
    } as unknown as SupabaseClient;

    await jobs.schedule?.(db);

    expect(fromCalled).toBe(true);
  });
});
