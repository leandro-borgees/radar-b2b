import { describe, expect, it } from "vitest";
import {
  addFact, correctFact, deleteFact, loadMemory, recall, sensitiveReason, setMemoryDisabled, type FactInput,
} from "@/modules/companies/memory";
import { anonymizeSubject, exportSubject } from "@/modules/privacy/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

async function scene() {
  const pg = await freshDb();
  const { ws, user } = await seedWorkspace(pg, "memoria");
  const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql, p)).rows[0].id;
  await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Novo',1,'open') returning id", [ws]);
  const company = await one("insert into companies (workspace_id,name) values ($1,'Cliente Teste') returning id", [ws]);
  const contact = await one("insert into contacts (workspace_id,company_id,name,source) values ($1,$2,'Mariana Exemplo','teste') returning id", [ws, company]);
  await pg.query("insert into past_orders (workspace_id,company_id,ordered_on,item,quantity,amount_cents,external_key) values ($1,$2,'2026-03-10','Garrafa',200,500000,'p1')", [ws, company]);
  const db = pgClient(pg);
  const fact = (over: Partial<FactInput> = {}): FactInput => ({ companyId: company, kind: "preference", key: "cor", value: "Prefere azul",
    sourceType: "conversation", sourceUrl: "https://exemplo.invalid/c1", eventDate: "2026-03-01", confidence: "high", ...over });
  return { pg, ws, user, company, contact, db, fact };
}
const TODAY = "2027-01-04";

describe("memória comercial da empresa", () => {
  it("monta linha do tempo e separa realizado de estimado", async () => {
    const s = await scene();
    await addFact(s.db, s.ws, s.fact());
    const m = await loadMemory(s.db, s.ws, s.company, TODAY);
    expect(m!.realizedCents).toBe(500000);
    expect(m!.estimatedCents).toBe(0);
    expect(m!.timeline.map((t) => t.label).join()).toContain("Garrafa");
    expect(m!.summary.join(" ")).toContain("Prefere azul");
  });
  it("informação vencida não contesta a nova", async () => {
    const s = await scene();
    await addFact(s.db, s.ws, s.fact({ expiresOn: "2020-01-01" }));
    await addFact(s.db, s.ws, s.fact({ value: "Prefere verde" }));
    expect((await recall(s.db, s.ws, s.company, "proposal", TODAY)).map((f) => f.value)).toEqual(["Prefere verde"]);
  });
  it("anonimização não quebra com texto no limite", async () => {
    const s = await scene();
    const long = "Mariana Exemplo ".repeat(32).slice(0, 500);
    await addFact(s.db, s.ws, s.fact({ kind: "fact", key: "nota", value: long }));
    await anonymizeSubject(s.db, s.ws, s.contact);
    expect((await s.pg.query<{ value: string }>("select value from company_memory")).rows[0].value).not.toContain("Mariana");
  });
  it("contradição marca contestado; correção substitui e atualiza o resumo", async () => {
    const s = await scene();
    const a = await addFact(s.db, s.ws, s.fact());
    await addFact(s.db, s.ws, s.fact({ value: "Prefere verde", sourceType: "order" }));
    let m = (await loadMemory(s.db, s.ws, s.company, TODAY))!;
    expect(m.facts.map((f) => f.status)).toEqual(["contested", "contested"]);
    expect(await recall(s.db, s.ws, s.company, "proposal", TODAY)).toEqual([]);
    await correctFact(s.db, s.ws, (a as { id: string }).id, "Prefere preto", TODAY);
    m = (await loadMemory(s.db, s.ws, s.company, TODAY))!;
    expect(m.facts.filter((f) => f.status === "current").map((f) => f.value)).toEqual(["Prefere preto"]);
    expect(m.summary.join(" ")).not.toContain("azul");
    expect((await recall(s.db, s.ws, s.company, "proposal", TODAY)).map((f) => f.value)).toEqual(["Prefere preto"]);
  });
  it("recupera só o relevante à finalidade, com fonte, sem vencidos nem restritos", async () => {
    const s = await scene();
    await addFact(s.db, s.ws, s.fact());
    await addFact(s.db, s.ws, s.fact({ kind: "objection", key: "preço", value: "Achou caro" }));
    await addFact(s.db, s.ws, s.fact({ kind: "fact", key: "antigo", value: "Feira de 2025", expiresOn: "2026-01-01" }));
    await addFact(s.db, s.ws, s.fact({ kind: "fact", key: "pagamento", value: "Prazo interno", sensitivity: "restricted" }));
    const marketing = await recall(s.db, s.ws, s.company, "marketing", TODAY);
    expect(marketing.map((f) => f.value)).toEqual(["Prefere azul"]);
    expect(marketing[0].source).toContain("https://exemplo.invalid/c1");
    expect((await recall(s.db, s.ws, s.company, "attendance", TODAY)).map((f) => f.value).sort()).toEqual(["Achou caro", "Prefere azul"]);
  });
  it("recusa dado sensível ou credencial e respeita a memória desligada", async () => {
    const s = await scene();
    expect(sensitiveReason("senha do portal: 123")).toBeTruthy();
    expect(sensitiveReason("CPF 123.456.789-09")).toBeTruthy();
    expect(await addFact(s.db, s.ws, s.fact({ value: "é diabético" }))).toMatchObject({ error: expect.any(String) });
    await addFact(s.db, s.ws, s.fact());
    await setMemoryDisabled(s.db, s.ws, s.company, true);
    expect(await recall(s.db, s.ws, s.company, "proposal", TODAY)).toEqual([]);
    expect(await addFact(s.db, s.ws, s.fact({ key: "x" }))).toMatchObject({ error: expect.stringContaining("desligada") });
    await setMemoryDisabled(s.db, s.ws, s.company, false);
    await setMemoryDisabled(s.db, s.ws, null, true);
    expect(await recall(s.db, s.ws, s.company, "proposal", TODAY)).toEqual([]);
  });
  it("anonimização apaga fatos do titular e exportação os inclui", async () => {
    const s = await scene();
    await addFact(s.db, s.ws, s.fact({ contactId: s.contact, value: "Prefere azul" }));
    await addFact(s.db, s.ws, s.fact({ key: "quem", value: "Mariana Exemplo decide as compras", kind: "fact" }));
    expect((await exportSubject(s.db, s.ws, s.contact)).companyMemory).toHaveLength(1);
    await anonymizeSubject(s.db, s.ws, s.contact);
    const rows = (await s.pg.query<{ value: string }>("select value from company_memory")).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].value).not.toContain("Mariana");
  });
  it("isolamento, acesso revogado, autoria e exclusão", async () => {
    const s = await scene();
    const other = await seedWorkspace(s.pg, "outra");
    const id = ((await addFact(s.db, s.ws, s.fact())) as { id: string }).id;
    const count = async (who: string) => asUser(s.pg, who, async () => (await s.pg.query("select id from company_memory")).rows.length);
    expect(await count(s.user)).toBe(1);
    expect(await count(other.user)).toBe(0);
    await s.pg.query("update memberships set revoked_at = now() where user_id = $1", [s.user]);
    expect(await count(s.user)).toBe(0);
    await deleteFact(s.db, s.ws, id);
    expect((await s.pg.query("select 1 from company_memory")).rows).toEqual([]);
  });
  it("sem a migração 0036 a memória fica indisponível sem quebrar", async () => {
    const s = await scene();
    await s.pg.exec("drop table company_memory, company_memory_settings");
    expect(await loadMemory(s.db, s.ws, s.company, TODAY)).toMatchObject({ unavailable: true, facts: [] });
    expect(await recall(s.db, s.ws, s.company, "proposal", TODAY)).toEqual([]);
    await anonymizeSubject(s.db, s.ws, s.contact);
  });
});
