import { describe, expect, it, vi } from "vitest";
import { discoverDaily, type Target } from "../src/modules/prospecting/discover";
import * as receita from "../src/modules/prospecting/receita";
import * as register from "../src/modules/prospecting/register";

const target = (over: Partial<Target> = {}): Target =>
  ({ id: "t1", cnae: "6201501", uf: "SP", city: "São Paulo", priority: "A", weight: 10, segment: "Tecnologia", ...over });
const company = (cnpj: string) => ({ cnpj, name: `Empresa ${cnpj}`, tradeName: null, cnae: "6201501", cnaeLabel: null,
  city: "São Paulo", state: "SP", size: null, status: "ATIVA", district: null, zone: null });

describe("captação automática", () => {
  it("respeita a cota diária mesmo com uma página maior que o restante", async () => {
    vi.spyOn(receita, "cityCode").mockResolvedValue("3550308");
    vi.spyOn(receita, "search").mockResolvedValue({ companies: [company("1"), company("2"), company("3")], inactive: 0, cursor: "x" });
    vi.spyOn(register, "registerCompanies").mockResolvedValue([
      { cnpj: "1", name: "Empresa 1", outcome: "created", id: "c1" },
      { cnpj: "2", name: "Empresa 2", outcome: "created", id: "c2" },
      { cnpj: "3", name: "Empresa 3", outcome: "created", id: "c3" },
    ]);
    const db = { from: () => ({ update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }) }) } as never;
    const result = await discoverDaily(db, "w1", [target()], 2);
    expect(result.created).toBe(2);
    expect(receita.search).toHaveBeenCalledTimes(1);
  });

  it("alvo com busca pendente (202) é tratado como falha deste ciclo e não trava os seguintes", async () => {
    vi.spyOn(receita, "cityCode").mockResolvedValue("3550308");
    vi.spyOn(receita, "search")
      .mockResolvedValueOnce({ job: "token-1" })
      .mockResolvedValueOnce({ companies: [company("9")], inactive: 0, cursor: null });
    vi.spyOn(register, "registerCompanies").mockResolvedValue([{ cnpj: "9", name: "Empresa 9", outcome: "created", id: "c9" }]);
    const db = { from: () => ({ update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }) }) } as never;
    const result = await discoverDaily(db, "w1", [target({ id: "t1" }), target({ id: "t2", cnae: "6202300" })], 30);
    expect(result.created).toBe(1);
    expect(result.errors).toHaveLength(1);
  });

  it("cityCode que falha não interrompe o alvo seguinte", async () => {
    vi.spyOn(receita, "cityCode").mockRejectedValueOnce(new Error("cidade não encontrada")).mockResolvedValueOnce("3550308");
    vi.spyOn(receita, "search").mockResolvedValue({ companies: [company("5")], inactive: 0, cursor: null });
    vi.spyOn(register, "registerCompanies").mockResolvedValue([{ cnpj: "5", name: "Empresa 5", outcome: "created", id: "c5" }]);
    const db = { from: () => ({ update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }) }) } as never;
    const result = await discoverDaily(db, "w1", [target({ id: "t1" }), target({ id: "t2", cnae: "6202300" })], 30);
    expect(result.created).toBe(1);
    expect(result.errors).toHaveLength(1);
  });

  it("outcome duplicate gera um log, não interrompe e não conta pra cota", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(receita, "cityCode").mockResolvedValue("3550308");
    vi.spyOn(receita, "search").mockResolvedValue({ companies: [company("7")], inactive: 0, cursor: null });
    vi.spyOn(register, "registerCompanies").mockResolvedValue([{ cnpj: "7", name: "Empresa 7", outcome: "duplicate" }]);
    const db = { from: () => ({ update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }) }) } as never;
    const result = await discoverDaily(db, "w1", [target()], 30);
    expect(result.created).toBe(0);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
