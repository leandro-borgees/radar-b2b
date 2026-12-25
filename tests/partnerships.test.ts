import { describe, expect, it } from "vitest";
import { classify, manualKey } from "@/modules/partnerships/rules";
import { registerSuggestion, suggestPartners } from "@/modules/partnerships/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

describe("classificação de parceiros", () => {
  const c = (name: string, cnae?: string, segment?: string) => classify({ id: "1", name, cnae, segment });
  it("usa o CNAE, com palavra específica na frente, e não inventa", () => {
    expect(c("Alfa Ltda", "7311-4/00")?.kind).toBe("advertising");
    expect(c("Alfa Ltda", "5620102")?.kind).toBe("buffet");
    expect(c("Beta Endomarketing", "7311400")?.kind).toBe("endomarketing");
    expect(c("Gráfica Gama")?.kind).toBe("print");
    expect(c("Delta Metalúrgica", "2599399")).toBeNull();
    expect(manualKey("  Ação   Eventos ")).toBe("name:acao eventos");
  });
});

describe("parcerias no banco", () => {
  it("sugere só da base, não duplica, e comissão só o proprietário aprova", async () => {
    const pg = await freshDb();
    const { ws, user } = await seedWorkspace(pg, "parc", "sales");
    const db = pgClient(pg);
    await pg.query("insert into companies (workspace_id,name,cnae) values ($1,'Agência Teste','7311400'),($1,'Padaria Teste','1091102')", [ws]);
    const [s, ...rest] = await suggestPartners(db, ws);
    expect(rest).toEqual([]);
    expect(await registerSuggestion(db, ws, s, "teste")).toBe("created");
    expect(await registerSuggestion(db, ws, s, "teste")).toBe("exists");
    expect(await suggestPartners(db, ws)).toEqual([]);
    const row = (await pg.query<Record<string, unknown>>("select potential,recurring,commission_bps,status from partnerships")).rows[0];
    expect(row).toEqual({ potential: "unknown", recurring: null, commission_bps: null, status: "prospect" });
    await expect(asUser(pg, user, () => pg.query("update partnerships set commission_bps=1000, commission_approved_by=$1", [user])))
      .rejects.toThrow(/proprietário/);
  });
});
