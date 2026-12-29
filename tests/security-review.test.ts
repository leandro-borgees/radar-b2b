/** Achados da revisão de segurança do Radar 3.0. */
import { describe, expect, it } from "vitest";
import { anonymizeSubject, exportSubject } from "@/modules/privacy/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

async function setup(slug: string) {
  const pg = await freshDb();
  const { ws, user } = await seedWorkspace(pg, slug);
  const db = pgClient(pg);
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(sql, p)).rows[0]?.id;
  const rows = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  return { pg, db, ws, user, one, rows };
}

describe("anonimização: cópias feitas pelo diretor", { timeout: 60_000 }, () => {
  it("limpa o item ligado à oportunidade e a execução da Skill, mesmo com homônimo e só o primeiro nome", async () => {
    const t = await setup("sec-dir");
    const stage = await t.one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Novo','open',1) returning id", [t.ws]);
    const person = () => t.one("insert into contacts (workspace_id,name,source) values ($1,'Joana Prado','manual') returning id", [t.ws]);
    const contact = (await person())!;
    await person();
    const opp = await t.one("insert into opportunities (workspace_id,contact_id,stage_id,title,signal_reason) values ($1,$2,$3,'Brindes','pedido') returning id", [t.ws, contact, stage]);
    const task = await t.one(`insert into agent_tasks (workspace_id,agent,kind,title,input,output,summary,status)
      values ($1,'skill','skill.run','Follow-up',$2,$3,'Joana espera retorno','done') returning id`,
      [t.ws, JSON.stringify({ input: { historico: "Joana pediu desconto" } }), JSON.stringify({ texto: "Oi Joana" })]);
    const skill = await t.one("insert into skills (workspace_id,slug) values ($1,'follow-up-proposta') returning id", [t.ws]);
    const version = await t.one(`insert into skill_versions (workspace_id,skill_id,number,content,content_hash,status)
      values ($1,$2,1,'{}','h','draft') returning id`, [t.ws, skill]);
    await t.pg.query("insert into skill_runs (workspace_id,skill_id,version_id,task_id,status,input,output) values ($1,$2,$3,$4,'ok',$5,$6)",
      [t.ws, skill, version, task, JSON.stringify({ historico: "Joana pediu desconto" }), JSON.stringify({ texto: "Oi Joana" })]);
    await t.pg.query(`insert into director_items (workspace_id,day,key,title,href,opportunity_id,skill_task_id,score,reasons,next_action,dependency,note)
      values ($1,'2027-01-01','opp:1','Retomar Joana','/funil',$2,$3,10,$4,'Ligar para Joana','Falar com Joana','Joana viajou')`,
      [t.ws, opp, task, JSON.stringify([{ factor: "impacto", reason: "Joana quer desconto" }])]);

    const exported = await exportSubject(t.db, t.ws, contact);
    expect(exported.directorItems).toHaveLength(1);
    await anonymizeSubject(t.db, t.ws, contact);

    for (const table of ["director_items", "agent_tasks", "skill_runs"]) {
      expect(JSON.stringify(await t.rows(`select * from ${table} where workspace_id=$1`, [t.ws])), table).not.toContain("Joana");
    }
  });
});
