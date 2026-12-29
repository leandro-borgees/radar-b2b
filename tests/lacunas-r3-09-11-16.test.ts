import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { addFact, loadMemory } from "@/modules/companies/memory";
import { executePurge, PURGE_KIND, previewPurge, requestPurge } from "@/modules/privacy/retention";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: ReturnType<typeof pgClient>, A: string, user: string, company: string, opp: string;
const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql, p)).rows[0].id;
const today = "2026-12-26";

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws: A, user } = await seedWorkspace(pg, "lac-a"));
  company = await one("insert into companies (workspace_id,name) values ($1,'Cliente') returning id", [A]);
  const contact = await one("insert into contacts (workspace_id,company_id,name,source,email) values ($1,$2,'Joana Prado','t','joana@cliente.invalid') returning id", [A, company]);
  await one("insert into contacts (workspace_id,company_id,name,source,whatsapp_permission) values ($1,$2,'Saiu Fora','t','opted_out') returning id", [A, company]);
  const stage = await one("insert into funnel_stages (workspace_id,name,position) values ($1,'Novo',1) returning id", [A]);
  opp = await one("insert into opportunities (workspace_id,company_id,contact_id,stage_id,title,signal_reason) values ($1,$2,$3,$4,'Op','t') returning id", [A, company, contact, stage]);
}, 60_000);

describe("memória", () => {
  it("linha do tempo traz documentos e contatos autorizados, sem e-mail", async () => {
    await pg.query("insert into attachments (workspace_id,opportunity_id,storage_path,file_name,mime_type,size_bytes) values ($1,$2,$3,'briefing.pdf','application/pdf',1)",
      [A, opp, `${A}/briefing.pdf`]);
    const labels = (await loadMemory(db, A, company, today))!.timeline.map((t) => t.label).join("|");
    expect(labels).toContain("Documento anexado: briefing.pdf");
    expect(labels).toContain("Contato: Joana Prado");
    expect(labels).not.toContain("Saiu Fora");
    expect(labels).not.toContain("@");
  });

  it("retenção: desligada não apaga; a prévia bate com o expurgo", async () => {
    await addFact(db, A, { companyId: company, kind: "fact", key: "antigo", value: "v", sourceType: "manual" });
    await addFact(db, A, { companyId: company, kind: "fact", key: "novo", value: "v", sourceType: "manual" });
    await pg.query("update company_memory set updated_at = '2020-01-01' where key = 'antigo'");
    expect((await previewPurge(db, A, {})).total).toBe(0);
    expect((await previewPurge(db, A, { memory: 12 })).content.ids.memory).toHaveLength(1);
    const id = (await requestPurge(db, A, { memory: 12 }))!;
    const hash = (await pg.query<{ content_hash: string }>("select content_hash from approvals where id = $1", [id])).rows[0].content_hash;
    await asUser(pg, user, () => pg.query("select decide_approval($1,true,$2)", [id, hash]));
    expect((await executePurge(db, A, id, user))!.done).toEqual({ memory: 1 });
    expect((await pg.query("select key from company_memory")).rows).toEqual([{ key: "novo" }]);
    expect(PURGE_KIND).toBe("privacy.purge");
  });
});
