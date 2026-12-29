import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { opportunityBlocked, sweepProtected } from "@/modules/crm/protection";

/** Banco mínimo em memória: select/eq/in/order/range/insert/update. */
function fakeDb(tables: Record<string, Record<string, unknown>[]>, isProtected: (company: string) => boolean = () => false) {
  const touched: string[] = [];
  const from = (name: string) => {
    touched.push(name);
    const filters: ((r: Record<string, unknown>) => boolean)[] = [];
    let patch: Record<string, unknown> | null = null;
    const run = () => {
      const rows = (tables[name] ??= []).filter((r) => filters.every((f) => f(r)));
      if (patch) rows.forEach((r) => Object.assign(r, patch));
      return { data: rows.map((r) => ({ ...r })), error: null };
    };
    const q = {
      maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
      select: () => q, order: () => q, range: () => q,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
      in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return q; },
      update: (p: Record<string, unknown>) => { patch = p; return q; },
      insert: async (list: Record<string, unknown>[]) => {
        (tables[name] ??= []).push(...list.map((r, i) => ({ id: `n${tables[name].length + i}`, active: true, ...r })));
        return { error: null };
      },
      then: (ok: (v: unknown) => unknown) => Promise.resolve(run()).then(ok),
    };
    return q;
  };
  const rpc = async (_: string, args: { company: string }) => ({ data: isProtected(args.company), error: null });
  return { db: { from, rpc } as unknown as SupabaseClient, tables, touched };
}

describe("carteira protegida por planilha", () => {
  it("manda para triagem só oportunidades em andamento de empresa protegida", async () => {
    const opp = (id: string, company_id: string, stage_id = "open") =>
      ({ id, company_id, stage_id, workspace_id: "w", needs_triage: false });
    const f = fakeDb({
      funnel_stages: [{ id: "open", workspace_id: "w", kind: "open" }, { id: "won", workspace_id: "w", kind: "won" }],
      opportunities: [opp("a", "prot"), opp("b", "livre"), opp("c", "prot", "won")], sequences: [],
    }, (c) => c === "prot");
    expect(await sweepProtected(f.db, f.db, "w")).toBe(1);
    expect(f.tables.opportunities.map((o) => o.needs_triage)).toEqual([true, false, false]);
    expect(await opportunityBlocked(f.db, "w", "a")).toBe(true);
    expect(await opportunityBlocked(f.db, "w", "b")).toBe(false);
    expect(await opportunityBlocked(f.db, "w", "inexistente")).toBe(true);
  });
});
