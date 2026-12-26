import { describe, expect, it } from "vitest";
import { approvalReasons } from "@/modules/sales/briefing";
import { fingerprint, maxDiscountCents, parseCosts, priceQuote, withFee } from "@/modules/sales/pricing";
import { writeCosts } from "@/modules/sales/quoting";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const items = [{ description: "Garrafa", variant: "", engraving: "", quantity: 100, unit_price_cents: 1000 }];
const costs = { supply_cents: 60000, engraving_cents: 0, other_direct_cents: 0, packaging_cents: 0, freight_cost_cents: 0 };

describe("margem, markup e desconto máximo", () => {
  it("separa contribuição, margem sobre o preço e markup sobre o custo", () => {
    expect(priceQuote({ items, freightCents: 0, discountCents: 0, costs, minMarginBps: 0 }))
      .toMatchObject({ contribution: 40000, marginBps: 4000, markupBps: 6666 });
  });

  it("no limite o desconto passa e um centavo a mais não", () => {
    // Custo 600,00 e piso 30%: menor total = 600 / 0,7 = 857,142... -> 857,15; desconto máximo 142,85.
    const max = maxDiscountCents({ subtotal: 100000, freightCents: 0, costCents: 60000, minMarginBps: 3000 });
    expect(max).toBe(14285);
    const at = (d: number) => priceQuote({ items, freightCents: 0, discountCents: d, costs, minMarginBps: 3000 });
    expect(at(14285).needsApproval).toBe(false);
    expect(at(14286).needsApproval).toBe(true);
  });

  it("considera tributos e taxas, e não há desconto quando o piso não cabe", () => {
    // Piso 30% + taxa 10%: menor total = 600 / 0,6 = 1.000,00, ou seja, nenhum desconto.
    expect(maxDiscountCents({ subtotal: 100000, freightCents: 0, costCents: 60000, feeBps: 1000, minMarginBps: 3000 })).toBe(0);
    expect(maxDiscountCents({ subtotal: 100000, freightCents: 0, costCents: 60000, feeBps: 1100, minMarginBps: 3000 })).toBeNull();
    expect(maxDiscountCents({ subtotal: 100000, freightCents: 0, costCents: 1, feeBps: 5000, minMarginBps: 5000 })).toBeNull();
    expect(withFee(costs, 99999, 1000)).toEqual({ costs: { ...costs, other_direct_cents: 10000 }, fee: 10000 });
  });

  it("campo vazio é pendência; zero digitado não é", () => {
    const form: Record<string, string> = { supply_cents: "600", engraving_cents: "0" };
    const r = parseCosts((n) => form[n] ?? "");
    expect(r.costs.supply_cents).toBe(60000);
    expect(r.pending).toEqual(["other_direct_cents", "packaging_cents", "freight_cost_cents"]);
    const reasons = approvalReasons({ priced: { total: 1, marginBps: 9000 }, minMarginBps: 0, deliveryEstimate: null, today: "2027-01-01", pending: r.pending });
    expect(reasons).toEqual(["custo não informado: Outros diretos, Embalagem, Frete (custo)"]);
  });

  it("a impressão digital muda com qualquer número aprovado", () => {
    const v = { items, freight_cents: 0, discount_cents: 0 };
    expect(fingerprint(v, costs)).not.toBe(fingerprint(v, { ...costs, supply_cents: 60001 }));
    expect(fingerprint(v, costs)).not.toBe(fingerprint({ ...v, discount_cents: 1 }, costs));
  });
});

describe("banco: exceção de margem e custo pendente (0031)", () => {
  async function scene(extra: Record<string, unknown> = {}) {
    const pg = await freshDb();
    const { ws, user } = await seedWorkspace(pg, "margem");
    const manager = crypto.randomUUID();
    await pg.query("insert into auth.users (id, email) values ($1,'g@teste.invalid')", [manager]);
    await pg.query("insert into memberships (workspace_id, user_id, role) values ($1,$2,'commercial_manager')", [ws, manager]);
    await pg.query(`update workspaces set commercial_rules = '{"min_margin_bps":3000}' where id = $1`, [ws]);
    const stage = (await pg.query<{ id: string }>("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'x',99,'open') returning id", [ws])).rows[0].id;
    const opp = (await pg.query<{ id: string }>("insert into opportunities (workspace_id,title,stage_id,signal,signal_reason) values ($1,'o',$2,'observed_participation','teste') returning id", [ws, stage])).rows[0].id;
    const quote = (await pg.query<{ id: string }>("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'b') returning id", [ws, opp])).rows[0].id;
    const id = (await pg.query<{ id: string }>(
      `insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until,supply_confirmed)
       values ($1,$2,1,$3,100000,'2099-01-01',true) returning id`, [ws, quote, JSON.stringify(items)])).rows[0].id;
    const written = await writeCosts(pgClient(pg), { quote_version_id: id, workspace_id: ws, ...costs, margin_bps: 4000, ...extra });
    expect(written.error).toBeNull();
    const run = (user: string, sql: string, params: unknown[]) => asUser(pg, user, () => pg.query(sql, params));
    const approve = (who: string, as = who) => run(who, "update quote_versions set margin_approved_by = $2 where id = $1", [id, as]);
    const publish = (who: string) => run(who, "update quote_versions set status = 'published' where id = $1", [id]);
    return { pg, owner: user, manager, id, approve, publish };
  }

  it("custo pendente só publica com aprovação do proprietário, que fica auditada", async () => {
    const s = await scene({ pending_costs: ["engraving_cents"] });
    await expect(s.publish(s.owner)).rejects.toThrow(/aprovação do proprietário/);
    await expect(s.approve(s.manager)).rejects.toThrow(/Somente o proprietário/);
    await expect(s.approve(s.manager, s.owner)).rejects.toThrow(/em nome de quem aprova/);
    await s.approve(s.owner);
    await s.publish(s.owner);
    const log = await s.pg.query("select actor_id from audit_log where action = 'margin_exception' and entity_id = $1", [s.id]);
    expect(log.rows).toEqual([{ actor_id: s.owner }]);
  });

  it("o piso gravado no rascunho vale mesmo que o da operação seja menor", async () => {
    const s = await scene({ floor_bps: 4500, pending_costs: [] });
    await expect(s.publish(s.manager)).rejects.toThrow(/Margem abaixo/);
  });

  it("aprovação existente não cobre preço ou custo mudado depois por quem não é proprietário", async () => {
    const s = await scene({ pending_costs: [], floor_bps: 3000, supply_cents: 90000 });
    await s.approve(s.owner);
    const run = (sql: string, id = s.id) => asUser(s.pg, s.manager, () => s.pg.query(sql, [id]));
    await expect(run("update quote_versions set discount_cents = 50000, total_cents = 50000 where id = $1")).rejects.toThrow(/proprietário/);
    await expect(run("update quote_version_costs set supply_cents = 99000 where quote_version_id = $1")).rejects.toThrow(/proprietário/);
    await expect(run("update quote_versions set discount_cents = 50000, total_cents = 50000, status = 'published' where id = $1")).rejects.toThrow(/proprietário/);
    // Sem mudar número nenhum, a gestão publica a exceção que o proprietário autorizou.
    await s.publish(s.manager);
  });

  it("gestão segue ajustando proposta aprovada só por prazo, dentro do piso", async () => {
    const s = await scene({ pending_costs: [], floor_bps: 3000 });
    await s.approve(s.manager);
    await asUser(s.pg, s.manager, () => s.pg.query("update quote_versions set discount_cents = 100, total_cents = 99900 where id = $1", [s.id]));
    await asUser(s.pg, s.manager, () => s.pg.query("update quote_version_costs set supply_cents = 61000 where quote_version_id = $1", [s.id]));
    await s.publish(s.manager);
  });

  it("dentro do piso publica sem exceção", async () => {
    const s = await scene({ pending_costs: [], floor_bps: 3000 });
    await s.publish(s.manager);
  });
});
