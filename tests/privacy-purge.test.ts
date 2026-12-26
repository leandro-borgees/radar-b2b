/** Expurgo e cobertura da anonimização: banco em memória, storage imitado, dados fictícios. */
import { describe, expect, it } from "vitest";
import { executePurge, previewPurge, purgePolicy, requestPurge, PURGE_KIND } from "@/modules/privacy/retention";
import { anonymizeSubject, REMOVED } from "@/modules/privacy/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const OLD = "2020-01-10T12:00:00Z";
const ALL = { webhooks: 6, agent_logs: 6, assistant: 6, webchat: 6, drafts: 6, audit: 6, attachments: 6 };

async function setup() {
  const pg = await freshDb();
  const a = await seedWorkspace(pg, "exp-a"), b = await seedWorkspace(pg, "exp-b");
  const removed: string[] = [];
  const db = Object.assign(pgClient(pg), {
    storage: { from: () => ({ remove: async (paths: string[]) => { removed.push(...paths); return { error: null }; } }) },
  });
  const one = async (sql: string, params: unknown[] = []) => (await pg.query<{ id: string }>(sql, params)).rows[0]?.id;
  const count = async (table: string, where: string) => Number((await pg.query<{ n: string }>(`select count(*) n from ${table} where ${where}`)).rows[0].n);
  async function fill(ws: string, user: string) {
    const lost = await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Perdido','lost',9) returning id", [ws]);
    const company = await one("insert into companies (workspace_id,name) values ($1,'Empresa') returning id", [ws]);
    const contact = await one("insert into contacts (workspace_id,company_id,name,source,email,phone) values ($1,$2,'Maria Fictícia','manual','maria@x.invalid','5511933330000') returning id", [ws, company]);
    const opp = await one("insert into opportunities (workspace_id,company_id,contact_id,stage_id,title,signal_reason) values ($1,$2,$3,$4,'t','r') returning id", [ws, company, contact, lost]);
    await pg.query("insert into attachments (workspace_id,opportunity_id,storage_path,file_name,mime_type,size_bytes,created_at) values ($1,$2,$3,'a.pdf','application/pdf',1,$4)",
      [ws, opp, `${ws}/a.pdf`, OLD]);
    await pg.query("insert into webhook_events (provider,dedupe_key,workspace_id,payload,received_at) values ('whatsapp',$1,$2,$3,$4)",
      [`k-${ws}`, ws, JSON.stringify({ from: "5511933330000", text: "oi" }), OLD]);
    const task = await one("insert into agent_tasks (workspace_id,agent,kind,title,status,input,created_at) values ($1,'research','k','Tarefa','done',$2,$3) returning id",
      [ws, JSON.stringify({ q: "maria@x.invalid" }), OLD]);
    const run = await one("insert into agent_runs (workspace_id,task_id,agent,config_version,summary) values ($1,$2,'research',1,'s') returning id", [ws, task]);
    await pg.query("insert into tool_calls (workspace_id,run_id,tool,ok,detail) values ($1,$2,'ler',true,'d')", [ws, run]);
    await pg.query("insert into assistant_messages (workspace_id,user_id,role,body,created_at) values ($1,$2,'user','ligar para Maria Fictícia',$3)", [ws, user, OLD]);
    const conv = await one("insert into conversations (workspace_id,phone,referral,created_at) values ($1,'web:abc',$2,$3) returning id",
      [ws, JSON.stringify({ channel: "webchat", expires_at: OLD, name: "Visitante" }), OLD]);
    await pg.query("insert into messages (workspace_id,conversation_id,direction,body,status) values ($1,$2,'in','texto','received')", [ws, conv]);
    await pg.query("insert into reactivation_drafts (workspace_id,company_id,body,updated_at) values ($1,$2,'Olá',$3)", [ws, company, OLD]);
    await pg.query("insert into audit_log (workspace_id,action,entity,detail,created_at) values ($1,'x.update','y','{\"nome\":\"Maria Fictícia\"}',$2)", [ws, OLD]);
    await pg.query("insert into audit_log (workspace_id,action,entity,detail,created_at) values ($1,'approve','y','{\"hash\":\"h\"}',$2)", [ws, OLD]);
    return { contact: contact!, company: company!, opp: opp! };
  }
  return { pg, db, a, b, removed, one, count, fill };
}

describe("expurgo LGPD", { timeout: 60_000 }, () => {
  it("desligado por padrão e ignora prazos inválidos", () => {
    expect(purgePolicy({})).toEqual({});
    expect(purgePolicy({ privacy: { purge: { webhooks: 0, audit: "3", assistant: 200, drafts: 2 } } })).toEqual({ drafts: 2 });
  });

  it("prévia não altera; só executa com aprovação, uma vez, só na própria operação", async () => {
    const t = await setup();
    await t.fill(t.a.ws, t.a.user);
    await t.fill(t.b.ws, t.b.user);
    const preview = await previewPurge(t.db, t.a.ws, ALL);
    expect(Object.fromEntries(Object.entries(preview.content.ids).map(([k, v]) => [k, v.length])))
      .toEqual({ webhooks: 1, agent_logs: 1, assistant: 1, webchat: 1, drafts: 1, audit: 1, attachments: 1 });
    expect(await t.count("assistant_messages", "true")).toBe(2);

    const id = (await requestPurge(t.db, t.a.ws, ALL))!;
    expect(await executePurge(t.db, t.a.ws, id, t.a.user), "sem aprovação").toBeNull();
    const hash = (await t.pg.query<{ content_hash: string }>("select content_hash from approvals where id=$1", [id])).rows[0].content_hash;
    const decide = (user: string) => asUser(t.pg, user, async () =>
      (await t.pg.query<{ r: boolean }>("select decide_approval($1,true,$2) r", [id, hash])).rows[0].r);
    expect(await decide(t.b.user), "dono de outra operação").toBe(false);
    expect(await decide(t.a.user)).toBe(true);
    expect(await executePurge(t.db, t.b.ws, id, t.b.user)).toBeNull();

    const result = await executePurge(t.db, t.a.ws, id, t.a.user);
    expect(result).toEqual({ failed: [], done: { webhooks: 1, agent_logs: 1, assistant: 1, webchat: 1, drafts: 1, audit: 1, attachments: 1 } });
    expect(await executePurge(t.db, t.a.ws, id, t.a.user), "uso único").toBeNull();
    expect(t.removed).toEqual([`${t.a.ws}/a.pdf`]);

    const a = `workspace_id='${t.a.ws}'`, b = `workspace_id='${t.b.ws}'`;
    for (const [table, gone, kept] of [
      ["attachments", "true", 1], ["assistant_messages", "true", 1], ["reactivation_drafts", "true", 1],
      ["webhook_events", "payload <> '{}'", 1], ["agent_tasks", "input <> '{}'", 1], ["agent_runs", "summary is not null", 1],
      ["tool_calls", "detail is not null", 1], ["messages", "body is not null", 1], ["audit_log", "detail ? 'nome'", 1],
    ] as const) {
      expect(await t.count(table, `${a} and ${gone}`), table).toBe(0);
      expect(await t.count(table, `${b} and ${gone}`), `${table} da outra operação`).toBe(kept);
    }
    expect(await t.count("audit_log", `${a} and action='approve' and detail ? 'hash'`)).toBeGreaterThan(0);
    expect(await t.count("audit_log", `${a} and action='privacy_purge'`)).toBe(1);
    // Repetir: nada sobra para tratar.
    expect(await requestPurge(t.db, t.a.ws, ALL)).toBeNull();
    expect(await t.count("approvals", `action_kind='${PURGE_KIND}'`)).toBe(1);
  });

  it("o que mudou depois da prévia não é apagado", async () => {
    const t = await setup();
    await t.fill(t.a.ws, t.a.user);
    const id = (await requestPurge(t.db, t.a.ws, { drafts: 6 }))!;
    await t.pg.query("update reactivation_drafts set updated_at=now(), body='novo'");
    await t.pg.query("update approvals set status='approved' where id=$1", [id]);
    expect((await executePurge(t.db, t.a.ws, id, t.a.user))?.done).toEqual({ drafts: 0 });
    expect(await t.count("reactivation_drafts", "true")).toBe(1);
  });

  it("anonimização alcança webhooks, agentes, assistente, rascunho e auditoria; anexo só se pedido", async () => {
    const t = await setup();
    const { contact } = await t.fill(t.a.ws, t.a.user);
    await t.fill(t.b.ws, t.b.user);
    await anonymizeSubject(t.db, t.a.ws, contact);
    const a = `workspace_id='${t.a.ws}'`;
    expect(await t.count("webhook_events", `${a} and payload <> '{}'`)).toBe(0);
    expect(await t.count("agent_tasks", `${a} and input <> '{}'`)).toBe(0);
    expect(await t.count("assistant_messages", `${a} and body='${REMOVED}'`)).toBe(1);
    expect(await t.count("reactivation_drafts", a)).toBe(0);
    expect(await t.count("audit_log", `${a} and detail ? 'nome'`)).toBe(0);
    expect(await t.count("attachments", a)).toBe(1);
    expect(t.removed).toEqual([]);
    expect(await t.count("assistant_messages", `workspace_id='${t.b.ws}' and body like '%Maria%'`)).toBe(1);
  });
});
