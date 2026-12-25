import { describe, expect, it } from "vitest";
import { decodeText, parseCsv, readSpreadsheet } from "@/modules/reactivation/csv";
import { autoMapping, externalKey, parseDay, validateRows } from "@/modules/reactivation/mapping";
import { buildQueue, eligibility, type PastOrder } from "@/modules/reactivation/queue";

describe("CSV", () => {
  it("lê BOM, ponto e vírgula, aspas e quebra de linha no campo", () => {
    expect(parseCsv('\uFEFFa;b\r\n"x;1";"diz ""oi""\nfim"\r\n\r\n')).toEqual([["a", "b"], ["x;1", 'diz "oi"\nfim']]);
    expect(parseCsv("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(() => parseCsv('a\n"x')).toThrow();
  });
  it("aceita Windows-1252 e recusa arquivo inválido", async () => {
    expect(decodeText(new Uint8Array([0x41, 0xe7, 0xe3, 0x6f]))).toBe("Ação");
    await expect(readSpreadsheet("a.xlsx", new Uint8Array([1, 2, 3]))).rejects.toThrow(/CSV/);
    await expect(readSpreadsheet("a.xls", new Uint8Array())).rejects.toThrow(/xlsx/);
  });
});

describe("importação", () => {
  const header = ["Cliente", "CNPJ", "Data do pedido", "Produto", "Qtd", "Valor", "Opt-in"];
  const map = autoMapping("orders", header);
  it("mapeia colunas e ignora opt-in", () => {
    expect(map).toEqual({ company: 0, document: 1, date: 2, item: 3, quantity: 4, amount: 5 });
  });
  it("valida por linha e deduplica no arquivo", () => {
    const line = ["ACME", "12.345.678/0001-90", "05/03/2026", "Caneca", "1.000", "R$ 2.500,00", "sim"];
    const r = validateRows("orders", [line, line, ["X", "123", "31/02/2026", "", "0", "a", ""]], map);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ document: "12345678000190", date: "2026-03-05", quantity: 1000, amountCents: 250000 });
    expect(r.errors.map((e) => e.line)).toEqual([3, 4]);
    expect(r.errors[1].message).toMatch(/Item vazio.*CNPJ.*data.*quantidade.*valor/);
  });
  it("exige colunas obrigatórias", () => expect(validateRows("orders", [], {}).errors[0].message).toMatch(/Empresa/));
  it("chave estável entre arquivos, com ou sem número do pedido", () => {
    const a = { company: "Ação Ltda", date: "2026-03-05", item: "Caneca", quantity: 10 };
    expect(externalKey(a)).toBe(externalKey({ ...a, company: "  ACAO  LTDA " }));
    expect(externalKey(a)).not.toBe(externalKey({ ...a, quantity: 11 }));
    expect(externalKey({ ...a, orderId: "77" })).toBe(externalKey({ orderId: "77", item: "caneca" }));
  });
  it("datas", () => { expect(parseDay("1/2/2026")).toBe("2026-02-01"); expect(parseDay("2026-13-01")).toBeNull(); });
});

describe("fila", () => {
  const o = (d: string, extra: Partial<PastOrder> = {}): PastOrder => ({ company_id: "c", contact_id: null, ordered_on: d,
    item: "Caneca", quantity: 100, event_name: null, art_reference: null, external_key: d, ...extra });
  it("sugere data por recorrência, evento e arte", () => {
    expect(buildQueue([o("2026-01-01"), o("2026-04-01", { contact_id: "p" })])[0])
      .toMatchObject({ kind: "recorrencia", suggestedOn: "2026-05-31", contactId: "p" });
    expect(buildQueue([o("2026-01-01", { event_name: "Expo" })])[0]).toMatchObject({ kind: "evento", suggestedOn: "2026-11-17" });
    expect(buildQueue([o("2026-01-01", { art_reference: "A1" })])[0].kind).toBe("arte");
  });
  it("bloqueia protegidos, descadastrados e sem permissão", () => {
    const base = { contactId: "p", permission: "marketing", protected: false, block: null };
    expect(eligibility(base).automation).toBe(true);
    expect(eligibility({ ...base, protected: true })).toMatchObject({ manual: false, automation: false });
    expect(eligibility({ ...base, permission: "opted_out" }).manual).toBe(false);
    expect(eligibility({ ...base, permission: "unknown" }).automation).toBe(false);
    expect(eligibility({ ...base, block: "limite" }).why).toBe("limite");
  });
});

describe("supressão", () => {
  it("bloqueia abordagem manual e automática", () => {
    expect(eligibility({ contactId: "c", permission: "marketing", protected: false, block: null, suppressed: true }))
      .toMatchObject({ manual: false, automation: false });
  });
});
