import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { sha256, newToken } from "@/lib/crypto";
import { askQuestion } from "@/modules/sales/proposal-question";
import { loadProposal, proposalFile } from "@/modules/sales/proposal-view";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), supabaseUrl: () => "https://banco.invalid" }));

let pg: PGlite;
let db: ReturnType<typeof pgClient>;
let ws: string, opp: string, quote: string, product: string;

const one = async (sql: string, params: unknown[]) => (await pg.query<{ id: string }>(sql, params)).rows[0].id;
const count = async (table: string) => (await pg.query<{ n: number }>(`select count(*)::int n from ${table} where opportunity_id = $1`, [opp])).rows[0].n;
async function link(version: string, expires = "2099-01-01") {
  const token = newToken();
  await pg.query("insert into proposal_links (workspace_id,quote_id,quote_version_id,token_hash,expires_at) values ($1,$2,$3,$4,$5)",
    [ws, quote, version, sha256(token), expires]);
  return token;
}
let v1: string;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws } = await seedWorkspace(pg, "publica"));
  await pg.query(`update workspaces set brand = '{"name":"Marca","logo_url":"https://exemplo.invalid/logo.png"}' where id = $1`, [ws]);
  product = await one("insert into products (workspace_id,slug,name,photos) values ($1,'g','Garrafa',array['x/a.jpg']) returning id", [ws]);
  const stage = await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'x',99,'open') returning id", [ws]);
  opp = await one("insert into opportunities (workspace_id,title,stage_id,signal,signal_reason) values ($1,'o',$2,'observed_participation','t') returning id", [ws, stage]);
  quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'Fatura') returning id", [ws, opp]);
  const items = [{ description: "Squeeze azul", variant: "", engraving: "", quantity: 10, unit_price_cents: 1234, product_id: product, cost_cents: 777 }];
  v1 = await one(`insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until,scope,supply_confirmed)
    values ($1,$2,1,$3,12340,'2099-01-01','Linha um\nLinha dois',true) returning id`, [ws, quote, JSON.stringify(items)]);
  await pg.query("insert into quote_version_costs (quote_version_id,workspace_id,supply_cents,margin_bps) values ($1,$2,7777,3697)", [v1, ws]);
  await pg.query("update quote_versions set status = 'published' where id = $1", [v1]);
});

describe("proposta pública", () => {
  it("página e PDF usam a versão fixa do link, com logo e imagem, sem custo nem margem", async () => {
    const token = await link(v1);
    await pg.query(`insert into quote_versions (workspace_id,quote_id,version,status,items,total_cents,valid_until)
      values ($1,$2,2,'draft','[]',0,'2099-01-01')`, [ws, quote]);
    const p = await loadProposal(db, token);
    expect(p).toMatchObject({ state: "ok", company: "Marca", logo: "https://exemplo.invalid/logo.png",
      images: ["https://banco.invalid/storage/v1/object/public/catalog/x/a.jpg"] });
    const file = (await proposalFile(db, token))!;
    const text = Buffer.from(file.bytes).toString("latin1");
    expect(file.name).toBe("proposta-" + (p.state === "ok" ? p.quote.number : 0) + "-v1.pdf");
    expect(text.startsWith("%PDF-")).toBe(true);
    for (const shown of ["Squeeze azul", "123,40", "Linha dois", "Marca"]) expect(text).toContain(shown);
    for (const hidden of ["77,77", "7,77", "36,9", "argem", "usto"]) expect(text).not.toContain(hidden);
    expect(JSON.stringify(p)).not.toContain("777");
  });

  it("link expirado ou desconhecido não mostra nem gera PDF", async () => {
    expect(await proposalFile(db, await link(v1, "2000-01-01"))).toBeNull();
    expect(await proposalFile(db, newToken())).toBeNull();
  });
});

describe("tirar dúvida", () => {
  it("vira tarefa e histórico uma vez só, com limite por link", async () => {
    const token = await link(v1);
    const ask = (question: string) => askQuestion(db, { token, name: "Ana", question });
    expect(await ask("Tem na cor verde?")).toBe("ok");
    expect(await ask("Tem na cor verde?")).toBe("ok");
    expect(await count("tasks")).toBe(1);
    expect(await count("activities")).toBe(1);
    const note = await pg.query<{ body: string }>("select body from activities where opportunity_id = $1", [opp]);
    expect(note.rows[0].body).toContain("Tem na cor verde?");
    for (const n of [1, 2, 3]) expect(await ask(`Pergunta ${n}`)).toBe("ok");
    expect(await ask("Mais uma")).toBe("limite");
    expect(await count("tasks")).toBe(4);
  });

  it("a mesma pergunta em outro dia vira tarefa nova", async () => {
    const before = await count("tasks");
    const token = await link(v1);
    for (const day of ["2027-01-01", "2027-01-01", "2027-01-08"]) {
      expect(await askQuestion(db, { token, name: "Ana", question: "Qual o prazo?" }, new Date(`${day}T12:00:00Z`))).toBe("ok");
    }
    expect(await count("tasks")).toBe(before + 2);
  });

  it("token inválido ou expirado não grava nada", async () => {
    const before = await count("tasks");
    for (const token of [newToken(), await link(v1, "2000-01-01")]) {
      expect(await askQuestion(db, { token, name: "Ana", question: "Oi, tudo bem?" })).toBe("link_invalido");
    }
    expect(await count("tasks")).toBe(before);
  });
});
