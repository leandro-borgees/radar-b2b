import { describe, expect, it } from "vitest";
import { byZone, zoneOf } from "@/modules/prospecting/zones";

describe("zonas de São Paulo", () => {
  it("classifica pelo CEP e só na capital", () => {
    const z = (cep: string) => zoneOf(cep, "SÃO PAULO", "SP");
    expect([z("03310-000"), z("08210000"), z("02011000"), z("01310100"), z("05010000"), z("05850000"), z("04547000")])
      .toEqual(["leste", "leste", "norte", "centro", "oeste", "sul", "sul"]);
    expect([z("05170000"), z("05206000"), z("05750000")]).toEqual(["norte", "norte", "sul"]);
    expect(zoneOf("13010000", "CAMPINAS", "SP")).toBeNull();
    expect(z("")).toBeNull();
  });
  it("põe a zona leste primeiro", () => {
    expect(byZone([{ zone: null }, { zone: "sul" as const }, { zone: "leste" as const }]).map((x) => x.zone)).toEqual(["leste", "sul", null]);
  });
});
