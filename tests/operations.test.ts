/** Saúde/alertas, direitos do titular e tempo de operação, contra o banco das migrações em memória. */
import { describe, expect, it } from "vitest";
import { denial } from "@/modules/agents/registry";
import { isSuppressed } from "@/modules/contacts/suppression";
import { beat, raiseAlerts, readHealth } from "@/modules/health/service";
import { anonymizeSubject, correctSubject, exportSubject, retentionCandidates, retentionMonths } from "@/modules/privacy/service";
import { parseEntries, summarize, TIME_ACTION, VOID_ACTION } from "@/modules/reports/time";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

async function setup() {
  const pg = await freshDb();
  const { ws } = await seedWorkspace(pg, "ops");
  const db = pgClient(pg);
  const one = async (sql: string, params: unknown[] = []) => (await pg.query<{ id: string }>(sql, params)).rows[0]?.id as string;
  return { pg, ws, db, one };
}

describe("saúde", { timeout: 60_000 }, () => {
  it("heartbeat, fila e alerta sem repetição", async () => {
    const t = await setup();
    const now = new Date();
    expect(await readHealth(t.db, now)).toMatchObject({ status: "down", heartbeatSeconds: null });
    await beat(t.db, {}, new Date(now.getTime() - 60_000));
    await beat(t.db, {}, now);
    expect(await readHealth(t.db, now)).toMatchObject({ status: "ok", heartbeatSeconds: 0, backlog: 0 });
    // O sentinela nunca é reivindicado.
    expect((await t.pg.query("select * from claim_jobs(5)")).rows).toHaveLength(0);
    await t.pg.query("insert into jobs (workspace_id,kind,status,run_at) values ($1,'x','failed',now()),($1,'x','pending',now() - interval '1 hour')", [t.ws]);
    expect(await readHealth(t.db, new Date())).toMatchObject({ status: "degraded", alert: true, failed24h: 1, backlog: 1 });
    // Uma falha isolada continua "degradado", mas não derruba o monitor externo.
    await t.pg.query("update jobs set status='done' where kind='x' and status='pending'");
    expect(await readHealth(t.db, new Date())).toMatchObject({ status: "degraded", alert: false });
    await t.pg.query("update jobs set status='pending' where kind='x' and status='done' and dedupe_key is null");
    expect(await raiseAlerts(t.db)).toBe(2);
    expect(await raiseAlerts(t.db)).toBe(0);
    await t.pg.query("update tasks set done_at=now()");
    expect(await raiseAlerts(t.db)).toBe(0);
  });
});

describe("direitos do titular", { timeout: 60_000 }, () => {
  it("exporta, corrige sem perder supressão e anonimiza", async () => {
    const t = await setup();
    const stage = await t.one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Novo','open',1) returning id", [t.ws]);
    const contact = await t.one("insert into contacts (workspace_id,name,email,phone,source) values ($1,'Maria Souza','maria@x.com','5511922220000','site') returning id", [t.ws]);
    const opp = await t.one("insert into opportunities (workspace_id,contact_id,stage_id,title,signal_reason) values ($1,$2,$3,'Pedido de Maria Souza','Contato recebido pelo site') returning id", [t.ws, contact, stage]);
    const conv = await t.one("insert into conversations (workspace_id,contact_id,phone) values ($1,$2,'5511922220000') returning id", [t.ws, contact]);
    await t.pg.query("insert into messages (workspace_id,conversation_id,direction,body) values ($1,$2,'in','meu CPF é 1')", [t.ws, conv]);
    await t.pg.query("insert into quote_requests (workspace_id,protocol,idempotency_key,opportunity_id,name,phone) values ($1,'p1','k1',$2,'Maria Souza','11922220000')", [t.ws, opp]);

    const data = await exportSubject(t.db, t.ws, contact);
    expect([data.messages.length, data.quoteRequests.length, data.opportunities.length]).toEqual([1, 1, 1]);

    await t.pg.query("insert into suppressions (workspace_id,channel,value,reason) values ($1,'email','maria@x.com','pediu')", [t.ws]);
    await correctSubject(t.db, t.ws, contact, { name: "Maria Souza", job_title: null, email: "maria@y.com", phone: "5511922220000" });
    expect(await isSuppressed(t.db, t.ws, "email", "maria@y.com")).toBe(true);

    await anonymizeSubject(t.db, t.ws, contact);
    const dump = JSON.stringify([
      (await t.pg.query("select name,email,phone from contacts")).rows,
      (await t.pg.query("select title,signal_reason from opportunities")).rows,
      (await t.pg.query("select phone from conversations")).rows,
      (await t.pg.query("select body from messages")).rows,
      (await t.pg.query("select name,phone from quote_requests")).rows,
    ]);
    expect(dump).not.toMatch(/Maria|maria@|922220000|CPF/);
    expect(await isSuppressed(t.db, t.ws, "email", "maria@y.com")).toBe(true);
    expect(await isSuppressed(t.db, t.ws, "whatsapp", "5511922220000")).toBe(true);
    await expect(anonymizeSubject(t.db, t.ws, contact)).resolves.toBeTruthy();
    // Outra operação não alcança o contato.
    await expect(exportSubject(t.db, crypto.randomUUID(), contact)).rejects.toThrow("não encontrado");
  });

  it("retenção desligada por padrão e só lista", async () => {
    expect(retentionMonths({})).toBeNull();
    expect(retentionMonths({ privacy: { retention_months: 1 } })).toBeNull();
    const t = await setup();
    await t.pg.query("insert into contacts (workspace_id,name,source,created_at) values ($1,'Antigo','site',now() - interval '3 years'),($1,'Novo','site',now())", [t.ws]);
    expect((await retentionCandidates(t.db, t.ws, 24)).candidates.map((c) => c.name)).toEqual(["Antigo"]);
    expect((await t.pg.query("select * from contacts")).rows).toHaveLength(2);
  });
});

describe("tempo de operação", () => {
  it("não compara sem baseline declarado e ignora estorno", () => {
    const detail = { day: "2026-12-01", activity: "Leads", minutes: 10, method: "timed", baselineMinutes: null };
    const rows = [{ id: 1, action: TIME_ACTION, detail }, { id: 2, action: TIME_ACTION, detail },
      { id: 3, action: VOID_ACTION, entity_id: "2", detail: {} }];
    const s = summarize(parseEntries(rows), [{ started_at: "2026-12-01T10:00:00Z", finished_at: "2026-12-01T10:00:05Z", cost_micros: null, source: "ai" }]);
    expect(s.human).toEqual({ count: 1, timed: 10, estimated: 0 });
    expect(s.comparison).toBeNull();
    expect(s.automated).toMatchObject({ seconds: 5, withoutCost: 1, costMicros: 0 });
  });
});

describe("whatsapp.reply", () => {
  it("é efeito externo do atendimento", () => {
    const cfg = { disabled_tools: [], manual: true };
    expect(denial("attendance", "whatsapp.reply", { ...cfg, autonomy: "draft" })).toContain("externa");
    expect(denial("attendance", "whatsapp.reply", { ...cfg, autonomy: "execute" })).toBeNull();
  });
});
