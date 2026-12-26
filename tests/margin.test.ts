import { describe, expect, it } from "vitest";
import { approvalReasons } from "@/modules/sales/briefing";
import { fingerprint, maxDiscountCents, parseCosts, parseItems, priceQuote, publicItems, withFee } from "@/modules/sales/pricing";
import { marginFloor, writeCosts } from "@/modules/sales/quoting";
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

describe("piso do produto vinculado pelo id (0041)", () => {
  const linked = (p: string, description = "Garrafa") => [{ ...items[0], description, product_id: p }];
  // Margem 40%; operação exige 30%, o produto "Garrafa" exige 50%.
  async function scene(first: (product: string) => object[] = (p) => linked(p)) {
    const pg = await freshDb();
    const { ws, user: owner } = await seedWorkspace(pg, "piso");
    const sales = crypto.randomUUID();
    await pg.query("insert into auth.users (id, email) values ($1,'v@teste.invalid')", [sales]);
    await pg.query("insert into memberships (workspace_id, user_id, role) values ($1,$2,'sales')", [ws, sales]);
    await pg.query(`update workspaces set commercial_rules = '{"min_margin_bps":3000}' where id = $1`, [ws]);
    const one = async (sql: string, params: unknown[]) => (await pg.query<{ id: string }>(sql, params)).rows[0].id;
    const product = async (name: string, floor: number) => {
      const id = await one("insert into products (workspace_id,slug,name) values ($1,$2,$2) returning id", [ws, name]);
      await pg.query("insert into product_commercials (product_id,workspace_id,min_margin_bps) values ($1,$2,$3)", [id, ws, floor]);
      return id;
    };
    const garrafa = await product("Garrafa", 5000);
    const caneca = await product("Caneca", 1000);
    const stage = await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'x',99,'open') returning id", [ws]);
    const opp = await one("insert into opportunities (workspace_id,title,stage_id,signal,signal_reason) values ($1,'o',$2,'observed_participation','teste') returning id", [ws, stage]);
    const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'b') returning id", [ws, opp]);
    const rows = first(garrafa);
    const id = await one(`insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until,supply_confirmed)
      values ($1,$2,1,$3,100000,'2099-01-01',true) returning id`, [ws, quote, JSON.stringify(rows)]);
    await writeCosts(pgClient(pg), { quote_version_id: id, workspace_id: ws, ...costs, margin_bps: 4000, pending_costs: [], floor_bps: 3000 });
    const asSales = (sql: string, params: unknown[]) => asUser(pg, sales, () => pg.query(sql, params));
    const edit = (next: object[]) => asSales("update quote_versions set items = $2 where id = $1", [id, JSON.stringify(next)]);
    const publish = () => asSales("update quote_versions set status = 'published' where id = $1", [id]);
    const floor = (next: object[]) => marginFloor(pgClient(pg), ws, next as typeof items, 3000, 3000, quote);
    return { pg, ws, owner, sales, quote, id, garrafa, caneca, asSales, edit, publish, floor };
  }

  it("renomear o item não perde o piso do produto", async () => {
    const s = await scene();
    const renamed = linked(s.garrafa, "Squeeze personalizado");
    await s.edit(renamed);
    await expect(s.publish()).rejects.toThrow(/Margem abaixo/);
    expect(await s.floor(renamed)).toBe(5000);
  });

  it("apagar o vínculo pela API não escapa do piso, nem apagando o item e recriando", async () => {
    const s = await scene();
    const free = [{ ...items[0], description: "Squeeze" }];
    await s.edit([]);
    await s.edit(free);
    await expect(s.publish()).rejects.toThrow(/Margem abaixo/);
    expect(await s.floor(free)).toBe(5000);
    await s.edit([{ ...items[0], description: "Squeeze", product_id: crypto.randomUUID() }]);
    await expect(s.publish()).rejects.toThrow(/Margem abaixo/);
    // A memória do vínculo não é gravável nem apagável por usuários.
    expect((await s.asSales("delete from quote_product_links where quote_id = $1", [s.quote])).affectedRows).toBe(0);
    await expect(s.asSales("insert into quote_product_links (workspace_id,quote_id,product_id) values ($1,$2,$3)", [s.ws, s.quote, s.caneca]))
      .rejects.toThrow(/row-level security/);
    // Versão nova do mesmo orçamento herda o piso.
    const v2 = (await s.asSales(`insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until)
      values ($1,$2,2,$3,100000,'2099-01-01') returning id`, [s.ws, s.quote, JSON.stringify(free)])).rows[0] as { id: string };
    const need = await s.pg.query<{ n: boolean }>("select private.needs_exception($1,$2,$3,100000) n", [s.ws, v2.id, JSON.stringify(free)]);
    expect(need.rows[0].n).toBe(true);
  });

  it("trocar o id por outro produto sem trocar o texto não solta o piso", async () => {
    const s = await scene();
    const forged = linked(s.caneca, "Squeeze");
    await s.edit(forged);
    await expect(s.publish()).rejects.toThrow(/Margem abaixo/);
    expect(await s.floor(forged)).toBe(5000);
  });

  it("trocar por outro produto do catálogo vale o piso do novo", async () => {
    const s = await scene();
    const other = linked(s.caneca, "Caneca");
    await s.edit(other);
    expect(await s.floor(other)).toBe(3000);
    await s.publish();
  });

  it("item antigo sem id segue valendo pelo nome, inclusive depois de renomeado", async () => {
    const s = await scene(() => items);
    await expect(s.publish()).rejects.toThrow(/Margem abaixo/);
    await s.edit([{ ...items[0], description: "Outro nome" }]);
    await expect(s.publish()).rejects.toThrow(/Margem abaixo/);
  });

  it("o formulário preserva o vínculo quando o texto do item é editado", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const form: Record<string, string> = { item_desc_0: "Novo texto", item_qty_0: "2", item_product_0: id, item_desc_1: "Livre", item_qty_1: "1", item_product_1: "x" };
    const parsed = parseItems((n) => form[n] ?? "", 2);
    expect(parsed[0].product_id).toBe(id);
    expect("product_id" in parsed[1]).toBe(false);
    expect(publicItems(parsed)[0].product_id).toBe(id);
  });
});
