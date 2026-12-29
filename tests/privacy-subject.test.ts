/** Anonimização: nomes em decisões, primeiro nome e apelido só no que é do titular, registros derivados. */
import { describe, expect, it } from "vitest";
import { executePurge, requestPurge } from "@/modules/privacy/retention";
import { ANONYMOUS, anonymizeSubject, correctSubject, exportSubject, previewAnonymization } from "@/modules/privacy/service";
import { DECLINED } from "@/modules/sales/proposal-public";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

async function setup() {
  const pg = await freshDb();
  const { ws, user } = await seedWorkspace(pg, "tit");
  const db = pgClient(pg);
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(sql, p)).rows[0]?.id;
  const rows = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  const stage = await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Perdido','lost',9) returning id", [ws]);
  const contact = await one("insert into contacts (workspace_id,name,source,email) values ($1,'Mariana Souza','manual','m@x.invalid') returning id", [ws]);
  async function deal(contactId: string | null, decidedBy: string, comment: string | null, version = 1) {
    const opp = await one("insert into opportunities (workspace_id,contact_id,stage_id,title,signal_reason) values ($1,$2,$3,'Brindes para Mariana','Mari pediu') returning id", [ws, contactId, stage]);
    const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'Loja') returning id", [ws, opp]);
    const qv = await one(`insert into quote_versions (workspace_id,quote_id,version,status,items,valid_until,delivery_estimate)
      values ($1,$2,$3,'published','[]','2099-01-01','2099-01-01') returning id`, [ws, quote, version]);
    const decision = await one("insert into proposal_decisions (workspace_id,quote_version_id,decision,decided_by_name,comment,decided_at) values ($1,$2,'changes_requested',$3,$4,'2020-01-01') returning id", [ws, qv, decidedBy, comment]);
    const art = await one("insert into art_versions (workspace_id,quote_id,version,storage_path,status,decided_by_name,decided_at,comment,token_hash,token_expires_at) values ($1,$2,1,$3,'pending',$4,'2020-01-01','a Mari gostou',$5,'2099-01-01') returning id",
      [ws, quote, `${ws}/art/${quote}/${qv}.png`, decidedBy, qv]);
    await pg.query("insert into proposal_links (workspace_id,quote_id,token_hash,expires_at) values ($1,$2,$3,'2099-01-01')", [ws, quote, `l-${qv}`]);
    await pg.query("insert into tasks (workspace_id,opportunity_id,title) values ($1,$2,'Ligar para Mariana')", [ws, opp]);
    return { opp, quote, decision, art, qv };
  }
  return { pg, db, ws, user, one, rows, contact: contact!, deal };
}

describe("anonimização: cobertura", { timeout: 60_000 }, () => {
  it("alcança decisões, primeiro nome, apelido e derivados sem tocar em terceiros", async () => {
    const t = await setup();
    const mine = await t.deal(t.contact, "Mariana", `${DECLINED} caro, diz a Mari`);
    const colleague = await t.deal(t.contact, "Carlos Lima", "ok para Carlos");
    const other = await t.deal(null, "Mariana", "Mari aprovou");
    await t.pg.query("insert into agent_memory (workspace_id,agent,key,value,source) values ($1,'research','k',$2,'t')",
      [t.ws, JSON.stringify({ note: "falar com Mariana Souza", keep: "Mariana Prado", n: 1 })]);
    await t.pg.query("insert into jobs (workspace_id,kind,payload,status) values ($1,'x',$2,'done'), ($1,'x',$2,'pending')",
      [t.ws, JSON.stringify({ to: "m@x.invalid" })]);

    const exported = await exportSubject(t.db, t.ws, t.contact);
    expect(exported.proposalDecisions.map((d) => d.decided_by_name)).toEqual(["Mariana"]);
    expect(JSON.stringify(exported)).not.toContain("token_hash");

    await t.pg.query("insert into director_reports (workspace_id,kind,period_start,content) values ($1,'daily','2026-01-01',$2)",
      [t.ws, JSON.stringify({ line: "Mariana Souza respondeu" })]);
    const task = await t.one("insert into agent_tasks (workspace_id,agent,kind,title) values ($1,'research','k','Achar Mariana Souza') returning id", [t.ws]);
    const run = await t.one("insert into agent_runs (workspace_id,task_id,agent,config_version) values ($1,$2,'research',1) returning id", [t.ws, task]);
    await t.pg.query("insert into tool_calls (workspace_id,run_id,tool,ok,detail) values ($1,$2,'ler',true,'m@x.invalid')", [t.ws, run]);
    for (const status of ["pending", "used"]) {
      await t.pg.query("insert into approvals (workspace_id,action_kind,subject,title,content,content_hash,status,expires_at) values ($1,'k','s','t',$2,'h',$3,'2099-01-01')",
        [t.ws, JSON.stringify({ to: "m@x.invalid" }), status]);
    }
    await t.pg.query("update jobs set status='failed' where status='done'");
    await t.pg.query("insert into audit_log (workspace_id,action,entity,entity_id,detail) values ($1,'approved','quote_versions',$2,'{\"nome\":\"Mariana\"}'), ($1,'publish','quote_versions',$2,'{\"v\":1}')",
      [t.ws, mine.qv]);

    await t.pg.query("insert into director_briefings (workspace_id,kind,period_start,content) values ($1,'daily','2026-01-01',$2)",
      [t.ws, JSON.stringify({ line: "Mariana Souza pediu" })]);
    await t.pg.query("insert into director_items (workspace_id,day,key,title,href,score,next_action,note) values ($1,'2026-01-01','k','Mariana Souza','/x',1,'Ligar para Mariana Souza','Mariana Souza viajou')", [t.ws]);

    await anonymizeSubject(t.db, t.ws, t.contact, { aliases: ["Mari"] });

    expect((await t.rows("select content from director_briefings"))[0].content).toEqual({ line: `${ANONYMOUS} pediu` });
    expect((await t.rows("select title,next_action,note from director_items"))[0])
      .toEqual({ title: ANONYMOUS, next_action: `Ligar para ${ANONYMOUS}`, note: `${ANONYMOUS} viajou` });

    expect(await t.rows("select action, detail from audit_log where entity_id=$1 order by action", [mine.qv]))
      .toEqual([{ action: "approved", detail: {} }, { action: "publish", detail: { v: 1 } }]);
    expect((await t.rows("select content from director_reports"))[0].content).toEqual({ line: `${ANONYMOUS} respondeu` });
    expect((await t.rows("select title from agent_tasks"))[0].title).toBe(`Achar ${ANONYMOUS}`);
    expect((await t.rows("select detail from tool_calls"))[0].detail).toBeNull();
    expect(await t.rows("select status, content, expires_at > now() as valid from approvals order by status"))
      .toEqual([{ status: "pending", content: {}, valid: false }, { status: "used", content: {}, valid: true }]);
    // Repetir com outro apelido não mexe no que já foi trocado.
    await t.pg.query("update opportunities set next_action='ligar Nana' where id=$1", [mine.opp]);
    await anonymizeSubject(t.db, t.ws, t.contact, { aliases: ["Nana"] });
    expect((await t.rows("select title,next_action from opportunities where id=$1", [mine.opp]))[0])
      .toEqual({ title: `Brindes para ${ANONYMOUS}`, next_action: `ligar ${ANONYMOUS}` });

    const decision = async (id: string) => (await t.rows("select decided_by_name,comment from proposal_decisions where id=$1", [id]))[0];
    expect(await decision(mine.decision!)).toEqual({ decided_by_name: ANONYMOUS, comment: DECLINED });
    expect(await decision(colleague.decision!)).toEqual({ decided_by_name: "Carlos Lima", comment: "ok para Carlos" });
    expect(await decision(other.decision!)).toEqual({ decided_by_name: "Mariana", comment: "Mari aprovou" });
    expect((await t.rows("select decided_by_name,comment,token_hash from art_versions where id=$1", [mine.art]))[0])
      .toEqual({ decided_by_name: ANONYMOUS, comment: null, token_hash: null });
    const [opp] = await t.rows("select title,signal_reason from opportunities where id=$1", [mine.opp]);
    expect(opp).toEqual({ title: `Brindes para ${ANONYMOUS}`, signal_reason: `${ANONYMOUS} pediu` });
    expect((await t.rows("select title from tasks where opportunity_id=$1", [mine.opp]))[0].title).toBe(`Ligar para ${ANONYMOUS}`);
    expect((await t.rows("select title from tasks where opportunity_id=$1", [other.opp]))[0].title).toBe("Ligar para Mariana");
    expect((await t.rows("select revoked_at is not null r from proposal_links where quote_id=$1", [mine.quote]))[0].r).toBe(true);
    expect((await t.rows("select value from agent_memory"))[0].value).toEqual({ note: `falar com ${ANONYMOUS}`, keep: "Mariana Prado", n: 1 });
    expect(await t.rows("select status, payload <> '{}' as full from jobs order by status")).toEqual([
      { status: "cancelled", full: false }, { status: "pending", full: true },
    ]);
  });

  it("homônimo: o nome completo sozinho não apaga registro solto", async () => {
    const t = await setup();
    await t.one("insert into contacts (workspace_id,name,source) values ($1,'Mariana Souza','manual') returning id", [t.ws]);
    await t.pg.query("insert into agent_memory (workspace_id,agent,key,value,source) values ($1,'research','k',$2,'t')",
      [t.ws, JSON.stringify({ note: "Mariana Souza" })]);
    await anonymizeSubject(t.db, t.ws, t.contact);
    expect((await t.rows("select value from agent_memory"))[0].value).toEqual({ note: "Mariana Souza" });
  });

  it("correção troca o nome antigo nas decisões do próprio titular", async () => {
    const t = await setup();
    const mine = await t.deal(t.contact, "Mariana Souza", null);
    const other = await t.deal(null, "Mariana Souza", null);
    await correctSubject(t.db, t.ws, t.contact, { name: "Marina Souza", job_title: null, email: "m@x.invalid", phone: null });
    const names = async (id: string) => (await t.rows("select decided_by_name n from proposal_decisions where id=$1", [id]))[0].n;
    expect(await names(mine.decision!)).toBe("Marina Souza");
    expect(await names(other.decision!)).toBe("Mariana Souza");
  });

  it("expurgo de decisões: só negócio perdido, com aprovação, mantém a recusa", async () => {
    const t = await setup();
    await t.deal(t.contact, "Mariana", `${DECLINED} caro`);
    const won = await t.deal(t.contact, "Mariana", "fechado");
    await t.pg.query("update opportunities set won_at=now() where id=$1", [won.opp]);
    const id = (await requestPurge(t.db, t.ws, { decisions: 6 }))!;
    const hash = (await t.rows<{ content_hash: string }>("select content_hash from approvals where id=$1", [id]))[0].content_hash;
    await asUser(t.pg, t.user, () => t.pg.query("select decide_approval($1,true,$2)", [id, hash]));
    expect(await executePurge(t.db, t.ws, id, t.user)).toEqual({ failed: [], done: { decisions: 2 } });
    expect(await t.rows("select decided_by_name,comment from proposal_decisions order by decided_by_name"))
      .toEqual([{ decided_by_name: "Mariana", comment: "fechado" }, { decided_by_name: "[expirado]", comment: DECLINED }]);
    expect(await requestPurge(t.db, t.ws, { decisions: 6 })).toBeNull();
  });
});

describe("prévia da anonimização", { timeout: 60_000 }, () => {
  it("conta o que será alterado sem gravar nada", async () => {
    const t = await setup();
    await t.deal(t.contact, "Mariana Souza", "ok");
    await t.pg.query("insert into agent_memory (workspace_id,agent,key,value,source) values ($1,'research','k',$2,'t')",
      [t.ws, JSON.stringify({ note: "falar com Mariana Souza" })]);
    await t.pg.query("insert into jobs (workspace_id,kind,payload,status) values ($1,'x',$2,'done')", [t.ws, JSON.stringify({ to: "m@x.invalid" })]);
    const snapshot = () => t.rows(`select (select jsonb_agg(c) from contacts c) c, (select jsonb_agg(o) from opportunities o) o,
      (select jsonb_agg(m) from agent_memory m) m, (select jsonb_agg(j) from jobs j) j, (select count(*) from suppressions) s`);
    const before = await snapshot();
    const preview = await previewAnonymization(t.db, t.ws, t.contact);
    expect(await snapshot()).toEqual(before);
    expect(preview.contact).toEqual(["Mariana Souza", "m@x.invalid"]);
    expect(preview.rows).toEqual(expect.arrayContaining([
      { label: "Oportunidades (textos revisados)", count: 1 }, { label: "Memória dos agentes", count: 1 }, { label: "Fila (itens encerrados)", count: 1 },
    ]));
  });
});
