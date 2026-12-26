import { describe, expect, it } from "vitest";
import { interval, matchImported, postSale, recovery, recurringRevenue, reminders, repurchases, rfm, seasonality,
  type Lost, type Purchase } from "@/modules/retention/rules";
import { loadPurchases, syncRetention } from "@/modules/retention/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const buy = (on: string, over: Partial<Purchase> = {}): Purchase => ({ companyId: "c", on, item: "Caneca", amountCents: 1000,
  marginCents: null, quantity: 100, eventName: null, artReference: null, ...over });
const lost = (reason: string, over: Partial<Lost> = {}): Lost => ({ opportunityId: "o", companyId: "c", title: "Proposta",
  reason, lostOn: "2026-01-10", desiredDelivery: null, newSignal: null, ...over });

describe("regras de retenção", () => {
  it("pós-venda D+3 e D+15, sem avaliação após retrabalho", () => {
    const d = { orderId: "1", companyId: "c", opportunityId: "o", deliveredOn: "2026-03-01", item: "Caneca", reworked: false, satisfaction: null };
    expect(postSale([d], reminders(null), "2026-03-02").map((s) => [s.kind, s.dueOn]))
      .toEqual([["satisfaction", "2026-03-04"], ["review_referral", "2026-03-16"]]);
    expect(postSale([{ ...d, reworked: true }], reminders(null), "2026-03-02")).toHaveLength(1);
    expect(postSale([d], reminders({ retention: { satisfactionDays: 5 } }), "2026-03-02")[0].dueOn).toBe("2026-03-06");
  });
  it("só estima recompra com intervalo real", () => {
    expect(interval(["2025-01-01"])).toBeNull();
    expect(interval(["2025-01-01", "2025-04-11", "2025-07-20"])).toBe(100);
    expect(repurchases([buy("2025-01-01")], "2026-01-01")).toEqual([]);
    expect(repurchases([buy("2025-01-01"), buy("2025-07-01")], "2025-08-01")[0]).toMatchObject({ kind: "repurchase", dueOn: "2025-11-29" });
  });
  it("trata cada motivo de perda", () => {
    expect(recovery(lost("Preço"))?.dueOn).toBe("2026-01-17");
    expect(recovery(lost("Prazo não atende", { desiredDelivery: "2026-02-01" }))?.dueOn).toBe("2026-12-18");
    expect(recovery(lost("Comprou de outro fornecedor"))?.title).toMatch(/complemento/);
    expect(recovery(lost("Sem orçamento"))?.title).toMatch(/orçamento/);
    expect(recovery(lost("Sem retorno do cliente"))).toBeNull();
    expect(recovery(lost("Sem retorno do cliente", { newSignal: { id: "s", description: "Feira nova" } }))?.dedupeKey).toBe("recovery:o:s");
    expect(recovery(lost("Carteira protegida"))).toBeNull();
  });
  it("RFM, receita recorrente e sazonalidade só com base", () => {
    const list = [buy("2025-01-01"), buy("2025-07-01", { amountCents: null }), buy("2025-09-01")];
    expect(rfm(list, "2025-10-01")[0]).toMatchObject({ segment: "recurring", frequency: 3, valueCents: 2000, missingValue: 1, marginCents: null });
    expect(recurringRevenue(list, "2025-01-01", "2025-12-31")).toEqual({ totalCents: 2000, repeatCents: 1000, missing: 1 });
    expect(seasonality(list)).toBeNull();
  });
});

describe("pedido importado que também foi entregue pelo Radar", () => {
  const sale = { companyId: "c", items: ["Caneca"], quantity: 100, amountCents: 1000, orderedOn: "2026-03-01", deliveredOn: "2026-03-20" };
  const past = buy("2026-03-02", { item: " caneca " });
  it("só funde quando empresa, item, quantidade, valor e data batem", () => {
    expect(matchImported([past], [sale])).toEqual({ same: [{ past: 0, sale: 0 }], doubts: [] });
  });
  it("sinaliza em vez de fundir quando falta certeza", () => {
    for (const p of [{ ...past, amountCents: null }, { ...past, quantity: 90 }, { ...past, item: "Caneca azul" }, { ...past, on: "2026-04-10" }]) {
      expect(matchImported([p], [sale])).toEqual({ same: [], doubts: [{ past: 0, sale: 0 }] });
    }
    // Dois candidatos iguais: não há como saber qual é.
    expect(matchImported([past, past], [sale]).same).toEqual([]);
    expect(matchImported([past], [sale, sale]).doubts).toHaveLength(2);
  });
  it("conta a entrega uma vez, somando os pedidos da mesma versão", async () => {
    const order = (id: string, quantity: number) => ({ id, quote_version_id: "v", quantity, status: "delivered", created_at: "2026-03-01T12:00:00Z" });
    const tables: Record<string, unknown[]> = {
      past_orders: [{ company_id: "c", ordered_on: "2026-03-02", item: "Caneca", quantity: 100, amount_cents: "1000", event_name: "Feira", art_reference: null }],
      production_orders: [order("1", 60), order("2", 40), { ...order("3", 999), status: "in_production" }],
      production_events: ["1", "2"].map((id) => ({ order_id: id, status: "delivered", occurred_at: "2026-03-20T12:00:00Z" })),
      quote_versions: [{ id: "v", quote_id: "q", total_cents: 1000, items: [{ description: "Caneca" }] }],
      quotes: [{ id: "q", opportunity_id: "o" }],
      opportunities: [{ id: "o", company_id: "c", title: "Canecas" }],
      quote_version_costs: [],
    };
    // Aplica eq/in das colunas presentes, para conferir que os filtros no banco não mudam o resultado.
    const db = { from: (t: string) => {
      let rows = tables[t] as Record<string, unknown>[];
      const keep = (c: string, list: unknown[]) => { rows = rows.filter((r) => r[c] === undefined || list.includes(r[c])); return q; };
      const q = { select: () => q, eq: (c: string, v: unknown) => keep(c, [v]), in: keep, order: () => q,
        range: async () => ({ data: rows, error: null }) };
      return q;
    } } as unknown as Parameters<typeof loadPurchases>[0];
    const r = await loadPurchases(db, "w", "America/Sao_Paulo");
    expect(r).toMatchObject({ merged: 1, doubts: [] });
    expect(r.purchases.map((p) => [p.amountCents, p.eventName])).toEqual([[1000, "Feira"], [0, null]]);
  });
  it("ignora outra empresa ou outra época", () => {
    for (const p of [{ ...past, companyId: "x" }, { ...past, on: "2025-03-02" }]) {
      expect(matchImported([p], [sale])).toEqual({ same: [], doubts: [] });
    }
  });
});

describe("sincronização no banco", () => {
  it("é idempotente e bloqueia quem se descadastrou", async () => {
    const pg = await freshDb();
    const db = pgClient(pg);
    const { ws } = await seedWorkspace(pg, "ret");
    const company = (await db.from("companies").insert({ workspace_id: ws, name: "ACME" }).select("id").single()).data!.id;
    await db.from("contacts").insert({ workspace_id: ws, company_id: company, name: "Ana", email: "ana@teste.invalid", source: "teste" });
    for (const [i, on] of ["2025-01-10", "2025-07-10"].entries()) {
      const r = await db.from("past_orders").insert({ workspace_id: ws, company_id: company, ordered_on: on, item: "Caneca", external_key: `k${i}` });
      expect(r.error).toBeNull();
    }
    const run = () => syncRetention(db, ws, { today: "2025-08-01", timezone: "America/Sao_Paulo" });
    expect((await run()).created).toBe(1);
    expect((await run()).created).toBe(0);
    const status = async () => (await db.from("retention_actions").select("status").eq("workspace_id", ws)).data;
    expect(await status()).toEqual([{ status: "open" }]);
    await db.from("suppressions").insert({ workspace_id: ws, channel: "email", value: "ana@teste.invalid", reason: "pediu" });
    await run();
    expect(await status()).toEqual([{ status: "blocked" }]);
    await pg.close();
  }, 60_000);
});
