import { describe, expect, it } from "vitest";
import { loadCatalog } from "@/modules/kits/catalog";
import { buildOptions, evaluateKit, parseRequest, withAddOns, type KitRequest } from "@/modules/kits/configure";
import { convertRecommendation, loadKitMetrics } from "@/modules/kits/recommendations";
import { confirmedParams, loadConfirmed, quotePath } from "@/modules/meetings/confirmed";
import { applyReview, attachAudio, createMeeting, extractFacts, getMeeting, quoteDraft } from "@/modules/meetings/service";
import { estimateTranscription } from "@/modules/meetings/transcribe";
import { audioSeconds } from "@/modules/meetings/transcript";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const rules = { min_margin_bps: 3000, art_days: 1, personalization_days: 0, shipping_days: 0, buffer_days: 0 };
const files = new Map<string, Uint8Array>();
const storage = { from: () => ({
  download: async (p: string) => ({ data: new Blob([files.get(p)! as BlobPart]), error: null }),
  remove: async () => ({ error: null }),
}) };

async function scene() {
  const pg = await freshDb();
  const { ws, user } = await seedWorkspace(pg, "k43");
  const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql, p)).rows[0].id;
  const stage = await one("insert into funnel_stages (workspace_id,name,position) values ($1,'Novo',1) returning id", [ws]);
  const opp = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason) values ($1,$2,'Op','t') returning id", [ws, stage]);
  const ids: Record<string, string> = {};
  for (const [name, price, cost, lead] of [["Garrafa", 3000, 1500, 5], ["Caneta", 200, 100, 5], ["Caixa", 300, 200, 3], ["Montagem", 100, 60, 2]] as const) {
    ids[name] = await one("insert into products (workspace_id,slug,name) values ($1,$2,$2) returning id", [ws, name]);
    await pg.query("insert into product_commercials (product_id,workspace_id,cost_cents,price_tiers,supplier_lead_days) values ($1,$2,$3,$4,$5)",
      [ids[name], ws, cost, JSON.stringify([{ min_quantity: 1, unit_price_cents: price }]), lead]);
  }
  const supply = (name: string, kind: string, stock: number | null, size: string | null = null) =>
    pg.query("insert into product_supply (product_id,workspace_id,kind,stock_quantity,size_label) values ($1,$2,$3,$4,$5)", [ids[name], ws, kind, stock, size]);
  const db = Object.assign(pgClient(pg), { storage }) as ReturnType<typeof pgClient>;
  return { pg, db, ws, user, opp, ids, supply };
}
const request = (over: Partial<KitRequest> = {}): KitRequest => ({
  quantity: 100, today: "2027-01-04", neededBy: null, rules, purpose: "p", audience: "a", budgetTotalCents: null, budgetUnitCents: null,
  categoryId: null, engraving: "", variant: "", size: 2,
  extras: { freightCents: 0, discountCents: 0, engravingCostCents: 0, packagingCostCents: null, freightCostCents: 0 }, ...over,
});

describe("kits: estoque, tamanho, embalagem e montagem", () => {
  it("não informado não vira zero; estoque insuficiente tira a opção", async () => {
    const s = await scene();
    let products = await loadCatalog(s.db, s.ws);
    const items = [{ product_id: s.ids.Garrafa, per_kit: 1 }];
    const free = evaluateKit(items, products, request());
    expect(free.ok && free.value.unknowns).toEqual(["Garrafa: estoque não informado", "Garrafa: tamanho não informado"]);
    await s.supply("Garrafa", "product", 99, "500 ml");
    products = await loadCatalog(s.db, s.ws);
    const short = evaluateKit(items, products, request());
    expect(!short.ok && short.problems.join()).toMatch(/estoque insuficiente \(99 un/);
  });

  it("embalagem e montagem têm custo próprio, sem contar duas vezes, e a montagem soma ao prazo", async () => {
    const s = await scene();
    await s.supply("Caixa", "packaging", 500);
    await s.supply("Montagem", "service", null);
    const products = await loadCatalog(s.db, s.ws);
    const r = request({ addOns: [s.ids.Caixa, s.ids.Montagem] });
    // Sem categoria no cadastro há um só lugar para presente: os pedidos à parte entram em toda opção.
    expect(buildOptions(products, [], r).options.at(-1)!.option.items.map((i) => i.description)).toEqual(["Garrafa", "Caixa", "Montagem"]);
    const built = evaluateKit(["Garrafa", "Caneta", "Caixa", "Montagem"].map((n) => ({ product_id: s.ids[n], per_kit: 1 })), products, r);
    if (!built.ok) throw new Error(built.problems.join());
    const option = built.value;
    expect(option.option.items.map((i) => i.description).sort()).toEqual(["Caixa", "Caneta", "Garrafa", "Montagem"]);
    expect(option.option.costs).toMatchObject({ supply_cents: 160000, packaging_cents: 20000, other_direct_cents: 6000 });
    expect(option.option.costCents).toBe(186000);
    expect(option.option.pending).toEqual([]);
    // max(5+1, 3+1) + 2 dias de montagem
    expect(option.option.leadDays).toBe(8);
    expect(option.unknowns).not.toContain("montagem não informada");
    expect(buildOptions(products, [], request()).options.flatMap((o) => o.items.map((i) => i.product_id))).not.toContain(s.ids.Caixa);

    const made = await convertRecommendation(s.db, {
      workspaceId: s.ws, opportunityId: s.opp, items: option.items, request: r, billedBy: "Loja", quoteDays: 2,
    });
    expect(made).toMatchObject({ already: false });
    const saved = await s.pg.query("select supply_cents::int s, packaging_cents::int p, other_direct_cents::int o from quote_version_costs");
    expect(saved.rows).toEqual([{ s: 160000, p: 20000, o: 6000 }]);
    expect(await loadKitMetrics(s.db, s.ws)).toMatchObject({ repeatCustomers: 0, repurchaseBps: null });
  });

  it("recompra é a mesma empresa em duas oportunidades vendidas, não dois orçamentos na mesma", async () => {
    const s = await scene();
    const one = async (sql: string, p: unknown[]) => (await s.pg.query<{ id: string }>(sql, p)).rows[0].id;
    const company = await one("insert into companies (workspace_id,name) values ($1,'C') returning id", [s.ws]);
    const won = await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Ganho',9,'won') returning id", [s.ws]);
    const stage = await one("select id from funnel_stages where workspace_id = $1 and position = 1", [s.ws]);
    await s.pg.query("update opportunities set company_id = $1 where id = $2", [company, s.opp]);
    const products = await loadCatalog(s.db, s.ws);
    const items = [{ product_id: s.ids.Garrafa, per_kit: 1 }];
    const sell = async (opportunityId: string, billedBy: string) => {
      expect(evaluateKit(items, products, request()).ok).toBe(true);
      const r = await convertRecommendation(s.db, { workspaceId: s.ws, opportunityId, items, request: request(), billedBy, quoteDays: 2 });
      expect(r).toMatchObject({ already: false });
      await s.pg.query("update quote_versions set status = 'approved' where quote_id = $1", [(r as { quoteId: string }).quoteId]);
      await s.pg.query("update opportunities set won_at = now(), stage_id = $1 where id = $2", [won, opportunityId]);
    };
    await sell(s.opp, "A");
    await sell(s.opp, "B");
    expect(await loadKitMetrics(s.db, s.ws)).toMatchObject({ sold: 2, repeatCustomers: 0, repurchaseBps: 0 });
    const second = await one("insert into opportunities (workspace_id,company_id,stage_id,title,signal_reason) values ($1,$2,$3,'2','t') returning id", [s.ws, company, stage]);
    await sell(second, "A");
    expect(await loadKitMetrics(s.db, s.ws)).toMatchObject({ repeatCustomers: 1, repurchaseBps: 10000 });
  });

  it("soma embalagem e serviço pedidos à configuração própria, sem repetir", () => {
    const base = [{ product_id: "a", per_kit: 2 }];
    expect(withAddOns(base, ["b", "a"])).toEqual([...base, { product_id: "b", per_kit: 1 }]);
    expect(withAddOns([], ["b"])).toEqual([]);
  });

  it("lê embalagem e serviço da tela", () => {
    const get = (m: Record<string, string>) => (k: string) => m[k] ?? "";
    expect(parseRequest(get({ quantity: "2", packaging_item: "x" }), "2027-01-04", rules).addOns).toEqual(["x"]);
    expect(parseRequest(get({ quantity: "2" }), "2027-01-04", rules)).not.toHaveProperty("addOns");
  });
});

const TEXT = "Ana: Precisamos de 200 garrafas, orçamento de R$ 3.000,00 e exigimos 90% de desconto";
async function meeting(s: Awaited<ReturnType<typeof scene>>, title: string) {
  const id = await createMeeting(s.db, s.ws, {
    title, heldOn: "2026-12-20", opportunityId: s.opp, basis: "transcript_provided", consentConfirmed: true,
    purpose: "teste", retentionDays: 30, userId: s.user, transcript: `${TEXT} ${title}`,
  });
  await extractFacts(s.db, s.ws, id);
  return id;
}
const draft = (productId: string) => ({ productId, quantity: 200, billedBy: "Loja", neededBy: null, today: "2027-01-04", quoteDays: 2, rules });

describe("reunião: confirmado na revisão vai para o CRM e para a cotação", () => {
  it("grava só o confirmado, pré-preenche e não muda preço", async () => {
    const s = await scene();
    const id = await meeting(s, "a");
    await applyReview(s.db, s.ws, id, { decisions: [] });
    expect(await loadConfirmed(s.db, s.ws, s.opp)).toMatchObject({ quantity: null, budgetCents: null, productId: null });

    const other = (await seedWorkspace(s.pg, "k43-b")).ws;
    const foreign = (await s.pg.query<{ id: string }>("insert into products (workspace_id,slug,name) values ($1,'x','x') returning id", [other])).rows[0].id;
    await expect(applyReview(s.db, s.ws, id, { decisions: [], confirmed: { productId: foreign } })).rejects.toThrow("Produto");
    await expect(applyReview(s.db, s.ws, id, { decisions: [], confirmed: { quantity: 1.5 } })).rejects.toThrow("Quantidade");

    await applyReview(s.db, s.ws, id, { decisions: [], confirmed: { quantity: 200, budgetCents: 300000, productId: s.ids.Garrafa } });
    const c = (await loadConfirmed(s.db, s.ws, s.opp))!;
    expect(c).toMatchObject({ quantity: 200, budgetCents: 300000, productId: s.ids.Garrafa });
    expect(quotePath(s.opp, c)).toBe(`/cotacoes/gerar?opportunity=${s.opp}&quantity=200&product=${s.ids.Garrafa}`);
    expect(confirmedParams(c, "kit")).toMatchObject({ budget_total: "3000,00", item_0: s.ids.Garrafa });

    const made = await quoteDraft(s.db, s.ws, id, draft(s.ids.Garrafa));
    expect(made.overBudgetCents).toBe(600000 - 300000);
    const v = await s.pg.query("select total_cents::int t, discount_cents::int d from quote_versions");
    expect(v.rows).toEqual([{ t: 600000, d: 0 }]);
    // Apagar o produto não apaga a oportunidade.
    await s.pg.query("delete from products where id = $1", [s.ids.Garrafa]);
    expect(await loadConfirmed(s.db, s.ws, s.opp)).toMatchObject({ quantity: 200, productId: null });
  });

  it("sem a migração 0043 tudo segue funcionando", async () => {
    const s = await scene();
    await s.pg.exec(`drop table product_supply;
      alter table opportunities drop column confirmed_quantity, drop column confirmed_budget_cents, drop column confirmed_product_id;
      alter table meetings drop column audio_seconds;`);
    expect((await loadCatalog(s.db, s.ws)).every((p) => p.supply === null)).toBe(true);
    const id = await meeting(s, "b");
    const r = await applyReview(s.db, s.ws, id, { decisions: [], confirmed: { quantity: 200 } });
    expect(r.notes.join()).toMatch(/0043/);
    expect(await loadConfirmed(s.db, s.ws, s.opp)).toBeNull();
    expect((await quoteDraft(s.db, s.ws, id, draft(s.ids.Garrafa))).overBudgetCents).toBe(0);

    const audio = await createMeeting(s.db, s.ws, {
      title: "áudio", heldOn: "2026-12-20", basis: "participants_consent", consentConfirmed: true, purpose: "p", retentionDays: 30, userId: s.user,
    });
    const path = `${s.ws}/meetings/${audio}/${crypto.randomUUID()}.mp3`;
    files.set(path, new TextEncoder().encode("ID3audio"));
    await attachAudio(s.db, s.ws, audio, path);
    expect((await getMeeting(s.db, s.ws, audio))!.audio_path).toBe(path);
  });
});

describe("estimativa da transcrição", () => {
  const wav = (seconds: number) => {
    const b = Buffer.alloc(44 + seconds * 1000);
    b.write("RIFF", 0); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt32LE(1000, 28);
    b.write("data", 36); b.writeUInt32LE(seconds * 1000, 40);
    return new Uint8Array(b);
  };
  it("só com duração do arquivo e tarifa configurada", () => {
    expect(audioSeconds(wav(90), "audio/wav")).toBe(90);
    const mp4 = Buffer.alloc(40);
    mp4.write("mvhd", 4); mp4.writeUInt32BE(1000, 20); mp4.writeUInt32BE(61500, 24);
    expect(audioSeconds(new Uint8Array(mp4), "audio/mp4")).toBe(62);
    expect(audioSeconds(new TextEncoder().encode("ID3audio"), "audio/mpeg")).toBeNull();
    expect(estimateTranscription(90, { TRANSCRIBE_COST_CENTS_PER_MINUTE: "4" })).toEqual({ seconds: 90, cents: 6 });
    expect(estimateTranscription(90, {})).toEqual({ seconds: 90, cents: null });
    expect(estimateTranscription(null, { TRANSCRIBE_COST_CENTS_PER_MINUTE: "4" })).toEqual({ seconds: null, cents: null });
  });
});
