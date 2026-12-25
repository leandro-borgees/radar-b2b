import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { toCsv } from "@/modules/crm/util";
import { opportunityBlocked, sweepProtected } from "@/modules/crm/protection";
import { parseCsv } from "@/modules/reactivation/csv";
import { importRows } from "@/modules/reactivation/import";
import { autoMapping, FIELDS, KINDS, templateHeader, validateRows } from "@/modules/reactivation/mapping";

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

describe("modelos CSV", () => {
  it("cada modelo é reconhecido por inteiro pelo mapeamento automático", () => {
    for (const kind of KINDS) {
      const [header] = parseCsv(toCsv(templateHeader(kind), []));
      expect(autoMapping(kind, header), kind).toEqual(Object.fromEntries(FIELDS[kind].map((f, i) => [f.key, i])));
    }
  });
});

describe("carteira protegida por planilha", () => {
  const header = ["Razão social", "CNPJ", "Site", "Nome fantasia"];
  const check = (lines: string[][]) => validateRows("protected", lines, autoMapping("protected", header));

  it("normaliza domínio e CNPJ e recusa o que não protegeria", () => {
    const r = check([["Acme Ltda", "1234567000199", "www.Acme.com.br/x", "Acme; Grupo A"],
      ["Beta", "1,23457E+13", "", ""], ["Gama", "", "sem site", ""]]);
    expect(r.rows[0]).toMatchObject({ document: "01234567000199", domain: "acme.com.br", aliases: ["Acme", "Grupo A"] });
    expect(r.errors.map((e) => e.line)).toEqual([3, 4]);
  });

  it("grava só em protected_accounts, sem duplicar nem perder identificador", async () => {
    const f = fakeDb({ protected_accounts: [] });
    const { rows } = check([["Acme Ltda", "12345678000199", "", "Acme"], ["ACME LTDA", "", "acme.com", ""],
      ["Acme Ltda", "98765432000100", "", ""]]);
    const first = await importRows(f.db, "w", "b", "protected", rows, "p1");
    expect(first).toMatchObject({ ok: 2, duplicates: 1 });
    expect(f.tables.protected_accounts).toHaveLength(2);
    expect(f.tables.protected_accounts[0]).toMatchObject({ partner_id: "p1", domain: "acme.com", document: "12345678000199" });
    expect(await importRows(f.db, "w", "b", "protected", rows, "p1")).toMatchObject({ ok: 0, duplicates: 3 });
    expect(f.tables.protected_accounts).toHaveLength(2);
    expect(f.touched).not.toContain("companies");
  });

  it("conta desativada vira erro de linha, sem reativar", async () => {
    const account = { id: "1", workspace_id: "w", company_name: "Acme", aliases: [], document: null, domain: null, rules: null, partner_id: "p", active: false };
    const f = fakeDb({ protected_accounts: [account] });
    const r = await importRows(f.db, "w", "b", "protected", check([["Acme", "", "", ""]]).rows, "p");
    expect(r.errors[0].message).toMatch(/NÃO protegida/);
    expect(f.tables.protected_accounts[0].active).toBe(false);
  });

  it("rede social não vale como domínio", () => expect(check([["X", "", "instagram.com/x", ""]]).errors).toHaveLength(1));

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
