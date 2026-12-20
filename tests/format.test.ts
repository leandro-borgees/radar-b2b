import { describe, expect, it } from "vitest";
import { phoneE164, toCents, today } from "@/lib/format";

describe("formatos", () => {
  it("converte dinheiro para centavos", () => {
    expect(toCents("1.234,56")).toBe(123456);
    expect(toCents("10.5")).toBe(1050);
    expect(toCents("abc")).toBeNull();
  });
  it("normaliza telefone brasileiro", () => expect(phoneE164("(11) 99999-8888")).toBe("5511999998888"));
  it("respeita o fuso da operação", () =>
    expect(today("America/Sao_Paulo", new Date("2026-12-21T01:00:00Z"))).toBe("2026-12-20"));
});
