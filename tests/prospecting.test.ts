import { describe, expect, it } from "vitest";
import { canRegister, isValidCnpj, parseCnpjList } from "@/modules/prospecting/cnpj";
import { cityCode, lookupMany, search, searchUrl, toCompany, type Fetch } from "@/modules/prospecting/receita";
import { registerCompanies } from "@/modules/prospecting/register";

const A = "00000000000191", B = "47960950000121";
const api = (cnpj: string, extra: Record<string, unknown> = {}) => ({
  cnpj, razao_social: "ACME EVENTOS LTDA", nome_fantasia: "ACME", cnae_fiscal: 8230001, cnae_fiscal_descricao: "Feiras",
  municipio: "CAMPINAS", uf: "SP", porte: "DEMAIS", descricao_situacao_cadastral: "ATIVA",
  qsa: [{ nome_socio: "Fulano Sócio" }], email: "a@acme.com", ddd_telefone_1: "1999999999", ...extra,
});
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe("CNPJ", () => {
  it("valida dígitos, inclusive alfanumérico, e recusa CPF", () => {
    expect(isValidCnpj(A)).toBe(true);
    expect(isValidCnpj("12ABC34501DE35")).toBe(true);
    expect(isValidCnpj("00000000000192")).toBe(false);
    expect(isValidCnpj("11111111111111")).toBe(false);
    expect(canRegister("12ABC34501DE35")).toBe(false);
    expect(parseCnpjList(`00.000.000/0001-91, ${A};123.456.789-09\n47.960.950/0001-21`))
      .toEqual({ valid: [A, B], invalid: ["123.456.789-09"] });
  });
});

describe("fonte", () => {
  it("não deixa sair sócios, contato nem CPF de MEI", () => {
    const c = toCompany(api(A, { razao_social: "MARIA DA SILVA 12345678909" }))!;
    expect(c.name).toBe("MARIA DA SILVA");
    expect(JSON.stringify(c)).not.toMatch(/Fulano|@|1999999999|12345678909/);
  });
  it("separa 404 e falha, e para tudo no 429", async () => {
    const fetcher: Fetch = async (url) => url.endsWith(A) ? json({}, 404) : json(api(B));
    expect((await lookupMany([A, B], { fetch: fetcher })).map((r) => r.ok)).toEqual([false, true]);
    let calls = 0;
    const out = await lookupMany(Array(9).fill(A), { fetch: async () => { calls++; return json({}, 429); } });
    expect(calls).toBeLessThanOrEqual(3);
    expect(out.every((r) => !r.ok)).toBe(true);
    const slow = await lookupMany([A], { fetch: async () => { throw new Error("timeout"); } });
    expect(slow[0]).toMatchObject({ ok: false });
  });
  it("não começa consulta depois do prazo", async () => {
    let calls = 0;
    const out = await lookupMany([A, B], { fetch: async () => { calls++; return json(api(A)); }, now: () => 0 }, 0);
    expect(calls).toBe(0);
    expect(out[0]).toMatchObject({ reason: expect.stringContaining("Não consultado") });
  });
  it("monta a busca, segue o token da fila e omite inativas", async () => {
    expect(searchUrl({ uf: "SP", cnae: "8230001", cityCode: "3509502" }))
      .toBe("https://minhareceita.org/?uf=SP&cnae_fiscal=8230001&limit=50&municipio=3509502");
    const urls: string[] = [];
    const replies = [json({ job: "T1" }, 202, { "retry-after": "1" }),
      json({ data: [api(A), api(B, { descricao_situacao_cadastral: "BAIXADA" })], cursor: "c1" })];
    const page = await search({ uf: "SP", cnae: "8230001", secondary: true },
      { fetch: async (u) => { urls.push(u); return replies.shift()!; }, sleep: async () => {} });
    expect(urls[1]).toBe("https://minhareceita.org/?job=T1");
    expect(page).toMatchObject({ inactive: 1, cursor: "c1", companies: [{ cnpj: A }] });
  });
  it("devolve o token quando a fila não termina no prazo", async () => {
    const page = await search({ uf: "SP", cnae: "8230001" },
      { fetch: async () => json({ job: "T2" }, 202, { "retry-after": "15" }) }, null, 1000);
    expect(page).toEqual({ job: "T2" });
  });
  it("acha a cidade sem depender de acento", async () => {
    const fetcher: Fetch = async () => json([{ id: 3550308, nome: "São Paulo" }]);
    expect(await cityCode("SP", "sao paulo", { fetch: fetcher })).toBe("3550308");
    await expect(cityCode("SP", "Nada", { fetch: fetcher })).rejects.toThrow(/não encontrada/);
  });
});

/** Banco mínimo: filtra por eq/is/ilike e registra inserções. */
function fakeDb(tables: Record<string, Record<string, unknown>[]>, protectedIds: string[] = []) {
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const filters: ((r: Record<string, unknown>) => boolean)[] = [];
    let inserted: Record<string, unknown> | null = null;
    const match = () => rows.filter((r) => filters.every((f) => f(r)));
    const q = {
      select: () => q, limit: () => q, order: () => q,
      range: async (a: number, b: number) => ({ data: match().slice(a, b + 1), error: null }),
      update: (v: Record<string, unknown>) => {
        const u = {
          eq: (k: string, x: unknown) => { filters.push((r) => r[k] === x); return u; },
          select: () => u,
          then: (ok: (r: unknown) => unknown) => { const hit = match(); hit.forEach((r) => Object.assign(r, v)); return ok({ data: hit, error: null }); },
        };
        return u;
      },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
      is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return q; },
      ilike: (k: string, v: string) => { filters.push((r) => String(r[k]).toLowerCase() === v.toLowerCase()); return q; },
      insert: (v: Record<string, unknown>) => { inserted = { id: `new${rows.length}`, ...v }; rows.push(inserted); return q; },
      maybeSingle: async () => ({ data: match()[0] ?? null, error: null }),
      single: async () => ({ data: inserted, error: null }),
      then: (ok: (v: unknown) => unknown) => ok({ data: match(), error: null }),
    };
    return q;
  };
  return { from, rpc: async (_: string, a: { company: string }) => ({ data: protectedIds.includes(a.company), error: null }) } as never;
}

describe("cadastro", () => {
  const company = toCompany(api(A))!;
  const account = (x: object) => ({ workspace_id: "w", active: true, company_name: "Outra", document: null, aliases: [], ...x });
  const run = async (tables: Record<string, Record<string, unknown>[]>, ids: string[] = []) => {
    const db = fakeDb(tables, ids);
    return (await registerCompanies(db, db, "w", [company]))[0].outcome;
  };
  it("cadastra nova e reconhece a existente", async () => {
    const tables = { companies: [] as Record<string, unknown>[] };
    expect(await run(tables)).toBe("created");
    expect(tables.companies[0]).toMatchObject({ workspace_id: "w", document: A, city: "CAMPINAS", state: "SP" });
    expect(await run(tables)).toBe("existing");
    expect(tables.companies).toHaveLength(1);
  });
  it("não insere conta protegida, por documento ou nome fantasia", async () => {
    for (const x of [{ document: "00.000.000/0001-91" }, { aliases: ["Acme"] }, { company_name: "Acme Eventos" }]) {
      const tables = { companies: [], protected_accounts: [account(x)] };
      expect(await run(tables)).toBe("protected");
      expect(tables.companies).toHaveLength(0);
    }
  });
  it("lê a carteira além da primeira página e não casa nomes vazios", async () => {
    const many = Array.from({ length: 1001 }, (_, i) => account({ company_name: `Conta ${i}` }));
    many[1000] = account({ document: A });
    expect(await run({ companies: [], protected_accounts: many })).toBe("protected");
    const db = fakeDb({ companies: [], protected_accounts: [account({ company_name: "S/A" })] });
    expect((await registerCompanies(db, db, "w", [{ ...company, tradeName: "SA" }]))[0].outcome).toBe("created");
  });
  it("completa cidade e UF vazias sem sobrescrever", async () => {
    const tables = { companies: [{ id: "c1", workspace_id: "w", document: A, city: "Valinhos", state: null }] as Record<string, unknown>[] };
    expect(await run(tables)).toBe("completed");
    expect(tables.companies[0]).toMatchObject({ city: "Valinhos", state: "SP" });
    expect(await run(tables)).toBe("existing");
  });
  it("respeita a proteção da já cadastrada e não duplica por nome", async () => {
    expect(await run({ companies: [{ id: "c1", workspace_id: "w", document: A }] }, ["c1"])).toBe("protected");
    expect(await run({ companies: [{ id: "c2", workspace_id: "w", name: company.name, document: null }] })).toBe("duplicate");
  });
});
