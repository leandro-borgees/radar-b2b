import { describe, expect, it } from "vitest";
import { calculation, suggestException } from "@/modules/sales/exception-suggestion";
import { overdueReceivables } from "@/modules/production/finance";
import { breaches, matchPolicies, parsePolicy, policiesFor, type MarginPolicy } from "@/modules/sales/margin-policy";
import { proposalCheck } from "@/modules/sales/proposal-check";
import { writeCosts } from "@/modules/sales/quoting";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const items = [{ description: "Garrafa", variant: "", engraving: "", quantity: 100, unit_price_cents: 1000 }];

/** Venda de 1.000,00; piso geral 30%; regra do segmento com o mínimo pedido. */
async function scene(o: { supply: number; rule: number; approver?: string }) {
  const pg = await freshDb();
  const { ws, user: owner } = await seedWorkspace(pg, "regra");
  const member = async (role: string) => {
    const id = crypto.randomUUID();
    await pg.query("insert into auth.users (id, email) values ($1,$2)", [id, `${role}@teste.invalid`]);
    await pg.query("insert into memberships (workspace_id, user_id, role) values ($1,$2,$3)", [ws, id, role]);
    return id;
  };
  const manager = await member("commercial_manager"), sales = await member("sales");
  const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;
  await pg.query(`update workspaces set commercial_rules = '{"min_margin_bps":3000}' where id = $1`, [ws]);
  const stage = await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'x',99,'open')", [ws]);
  const company = await one("insert into companies (workspace_id,name,segment) values ($1,'E','Educação')", [ws]);
  const opp = await one("insert into opportunities (workspace_id,title,stage_id,signal,signal_reason,company_id) values ($1,'o',$2,'observed_participation','t',$3)", [ws, stage, company]);
  const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'b')", [ws, opp]);
  const id = await one(`insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until,supply_confirmed,delivery_estimate)
    values ($1,$2,1,$3,100000,'2099-01-01',true,'2099-01-01')`, [ws, quote, JSON.stringify(items)]);
  await pg.query("insert into margin_policies (workspace_id,name,min_margin_bps,segment,approver) values ($1,'Escolas',$2,' educação ',$3)",
    [ws, o.rule, o.approver ?? "owner"]);
  const written = await writeCosts(pgClient(pg), { quote_version_id: id, workspace_id: ws, supply_cents: o.supply, engraving_cents: 0,
    other_direct_cents: 0, packaging_cents: 0, freight_cost_cents: 0, margin_bps: (100000 - o.supply) / 10, pending_costs: [], floor_bps: 3000 });
  expect(written.error).toBeNull();
  const run = (user: string, sql: string, p: unknown[] = [id]) => asUser(pg, user, () => pg.query(sql, p));
  return {
    pg, ws, id, quote, owner, manager, sales, run,
    approve: (who: string) => run(who, "update quote_versions set margin_approved_by = $2 where id = $1", [id, who]),
    publish: (who: string) => run(who, "update quote_versions set status = 'published' where id = $1"),
    check: () => proposalCheck(pgClient(pg), ws, id, new Date()),
  };
}

describe("regras de margem com alçada (0056)", () => {
  it("regra acima do piso barra a publicação; só o proprietário libera regra dele", async () => {
    const s = await scene({ supply: 65000, rule: 4000 });
    await expect(s.publish(s.sales)).rejects.toThrow(/alçada/);
    await expect(s.approve(s.manager)).rejects.toThrow(/alçada/);
    await s.approve(s.owner);
    await s.publish(s.sales);
    expect((await s.check()).ok).toBe(true);
  });

  it("regra do gestor: ele libera acima do piso, nunca abaixo dele", async () => {
    const ok = await scene({ supply: 65000, rule: 4000, approver: "commercial_manager" });
    await ok.approve(ok.manager);
    await ok.publish(ok.manager);
    expect((await ok.check()).ok).toBe(true);
    const low = await scene({ supply: 75000, rule: 4000, approver: "commercial_manager" });
    await expect(low.approve(low.manager)).rejects.toThrow(/Somente o proprietário/);
  });

  it("regra menor não afrouxa o piso", async () => {
    const s = await scene({ supply: 75000, rule: 1000 });
    await expect(s.publish(s.manager)).rejects.toThrow(/Margem abaixo/);
  });

  it("custo alterado depois da aprovação não fura a regra", async () => {
    const s = await scene({ supply: 55000, rule: 4000 });
    await s.approve(s.manager);
    await expect(s.run(s.manager, "update quote_version_costs set supply_cents = 65000 where quote_version_id = $1")).rejects.toThrow(/alçada/);
  });

  it("regra criada depois bloqueia o envio; sem a tabela nada muda", async () => {
    const s = await scene({ supply: 65000, rule: 1000 });
    await s.publish(s.manager);
    expect((await s.check()).ok).toBe(true);
    await s.pg.query("update margin_policies set min_margin_bps = 4000");
    expect(await s.check()).toMatchObject({ ok: false, reason: expect.stringContaining("Escolas") });
    await s.pg.exec("drop trigger guard_margin_policy on quote_versions; drop table margin_policies cascade");
    expect(await policiesFor(pgClient(s.pg), s.ws, s.quote, items)).toEqual([]);
    expect((await s.check()).ok).toBe(true);
  });
});

describe("regra por produto e vigência (0063)", () => {
  /** A regra do cenário vira regra do produto "Garrafa" (vínculo pelo nome). */
  async function byProduct(window: [string | null, string | null] = [null, null]) {
    const s = await scene({ supply: 65000, rule: 4000 });
    const product = (await s.pg.query<{ id: string }>(
      "insert into products (workspace_id,slug,name) values ($1,'garrafa','Garrafa') returning id", [s.ws])).rows[0].id;
    await s.pg.query("update margin_policies set segment = null, product_id = $1, valid_from = $2, valid_until = $3", [product, ...window]);
    return { ...s, product };
  }

  it("barra no banco e no envio; o gestor não passa o limite do proprietário", async () => {
    const s = await byProduct();
    await expect(s.publish(s.sales)).rejects.toThrow(/alçada/);
    await expect(s.approve(s.manager)).rejects.toThrow(/alçada/);
    expect(await policiesFor(pgClient(s.pg), s.ws, s.quote, items)).toHaveLength(1);
    expect(await policiesFor(pgClient(s.pg), s.ws, s.quote, [{ ...items[0], description: "Outro" }])).toEqual([]);
    await s.approve(s.owner);
    await s.publish(s.sales);
    expect((await s.check()).ok).toBe(true);
  });

  it("fora da vigência não vale, nem no banco nem no aplicativo", async () => {
    for (const window of [["2099-01-01", null], [null, "2000-01-01"]] as [string | null, string | null][]) {
      const s = await byProduct(window);
      expect(await policiesFor(pgClient(s.pg), s.ws, s.quote, items)).toEqual([]);
      await s.publish(s.sales);
    }
  });

  it("sem as colunas, as regras da 0056 seguem valendo", async () => {
    const s = await scene({ supply: 65000, rule: 4000 });
    await s.pg.exec("alter table margin_policies drop column product_id cascade, drop column valid_from cascade, drop column valid_until cascade");
    expect(await policiesFor(pgClient(s.pg), s.ws, s.quote, items)).toHaveLength(1);
  });

  it("o total sugerido cumpre o mínimo mesmo com taxa sobre o total", () => {
    const fee = (total: number) => Math.round((total * 777) / 10_000);
    const text = calculation({ totalCents: 100000, costCents: 65000 + fee(100000), feeCents: fee(100000), feeBps: 777,
      marginBps: 2723, requiredBps: 4000, approver: "proprietário", context: [] });
    const needed = Math.round(Number(/total seria R\$\s*([\d.]+,\d{2})/.exec(text)![1].replace(/\./g, "").replace(",", ".")) * 100);
    expect(((needed - 65000 - fee(needed)) * 10_000) / needed).toBeGreaterThanOrEqual(4000);
    expect(calculation({ totalCents: 1, costCents: 1, feeCents: 0, feeBps: 7000, marginBps: 0, requiredBps: 4000, approver: "x", context: [] })).not.toContain("total seria");
  });

  it("sugestão calcula sem IA e descarta número vindo do modelo", async () => {
    const facts = { totalCents: 100000, costCents: 65000, feeCents: 0, feeBps: 0, marginBps: 3500, requiredBps: 4000, approver: "proprietário", context: ["Item: Garrafa"] };
    const ai = (text: string) => ({ apiKey: "k", model: "m", limit: 1e6, used: async () => 0, record: async () => {},
      fetch: (async () => Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ justification: text }) }] }] })) as typeof fetch });
    const off = await suggestException({ ...ai("x"), apiKey: undefined }, facts);
    expect(off).toMatchObject({ source: "rules" });
    expect(off.calculation).toContain("1.083,34");
    expect(await suggestException(ai("Cliente recorrente com desconto de 90%."), facts)).toMatchObject({ source: "rules" });
    expect(await suggestException(ai("Pedido estratégico para o produto."), facts)).toMatchObject({ source: "ai" });
  });
});

describe("regras puras", () => {
  const base: MarginPolicy = { id: "1", name: "r", min_margin_bps: 4000, segment: null, campaign: null, min_quantity: null, max_quantity: 50, approver: "owner", active: true };
  it("casa quantidade e campanha e exige a alçada mais estrita", () => {
    const list = [base, { ...base, max_quantity: null, campaign: "Volta", approver: "commercial_manager" as const, min_margin_bps: 5000 }];
    expect(matchPolicies(list, { segment: null, campaign: null }, [{ quantity: 51 }])).toEqual([]);
    const hit = matchPolicies(list, { segment: null, campaign: "volta " }, [{ quantity: 10 }]);
    expect(breaches(hit, { total: 1, marginBps: 3999 })).toMatchObject({ approver: "owner", bps: 5000 });
    expect(breaches(hit, { total: 1, marginBps: 4500 })).toMatchObject({ approver: "commercial_manager" });
    expect(parsePolicy((n) => ({ name: "ab", margin: "40" } as Record<string, string>)[n] ?? "")).toHaveProperty("error");
    expect(parsePolicy((n) => ({ name: "ab", margin: "40,5", segment: "x" } as Record<string, string>)[n] ?? "")).toMatchObject({ min_margin_bps: 4050, approver: "owner" });
  });

  it("atraso só com vencimento passado e não coberto", () => {
    const e = (kind: string, amount_cents: number, due_on?: string) => ({ quote_id: "q", kind, amount_cents, due_on });
    expect(overdueReceivables([e("invoiced", 100), e("invoiced", 300, "2027-02-01")], "2027-01-10")).toEqual([]);
    expect(overdueReceivables([e("invoiced", 300, "2027-01-01"), e("invoiced", 200, "2027-01-05"), e("received", 350)], "2027-01-10"))
      .toEqual([{ quoteId: "q", cents: 150, since: "2027-01-05" }]);
    expect(overdueReceivables([e("invoiced", 300, "2027-01-10")], "2027-01-10")).toEqual([]);
  });
});
