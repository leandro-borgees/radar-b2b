import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailProvider, Mail, SendResult } from "@/modules/cadence/provider";
import { sendDraft, sendDue } from "@/modules/cadence/send";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

describe("limite diário de e-mail sob concorrência", () => {
  let pg: PGlite, db: SupabaseClient, ws: string, stage: string, n = 0;
  const outbox: Mail[] = [];
  let next: SendResult | null = null;
  const provider: EmailProvider = { name: "fake", allowsCold: false, async send(m) {
    outbox.push(m);
    const r = next ?? { ok: true as const, id: `p${outbox.length}` };
    next = null;
    return r;
  } };
  // Segunda-feira, 11h em São Paulo; cada teste usa um dia útil diferente.
  const day = (d: number) => new Date(`2027-03-${String(d).padStart(2, "0")}T14:00:00Z`);
  const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql + " returning id", p)).rows[0].id;
  const settings = (email: object) => pg.query(
    "insert into radar_settings (workspace_id,channels) values ($1,$2) on conflict (workspace_id) do update set channels=$2, automations_paused=false",
    [ws, JSON.stringify({ email })]);
  const on = { mode: "manual", fromEmail: "vendas@ageu.test", footer: "Ageu Brindes, Barueri/SP" };
  async function draft(at: Date, email = `p${++n}@cliente.test`) {
    const found = (await pg.query<{ id: string }>("select id from contacts where workspace_id=$1 and email=$2", [ws, email])).rows[0];
    const c = found?.id ?? await one("insert into contacts (workspace_id,name,email,source) values ($1,'Ana',$2,'t')", [ws, email]);
    const opp = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id,inbound_at) values ($1,$2,$3,'r',$4,$5)",
      [ws, stage, `${email} ${++n}`, c, at.toISOString()]);
    return one("insert into outreach_messages (workspace_id,opportunity_id,contact_id,channel,subject,body,context) values ($1,$2,$3,'email','Oi','Texto',jsonb_build_object('purpose','inbound'))", [ws, opp, c]);
  }
  const send = (id: string, at: Date) => sendDraft(db, ws, id, { provider, now: at });
  const count = (r: { status: string }[], s: string) => r.filter((x) => x.status === s).length;

  beforeAll(async () => {
    pg = await freshDb();
    ({ ws } = await seedWorkspace(pg, "quota"));
    db = pgClient(pg);
    stage = await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Oportunidade','open',1)", [ws]);
  });

  it("envios simultâneos não passam do teto", async () => {
    await settings({ ...on, dailyLimit: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await draft(day(8)));
    outbox.length = 0;
    const r = await Promise.all(ids.map((id) => send(id, day(8))));
    expect(outbox).toHaveLength(2);
    expect(count(r, "sent")).toBe(2);
    expect(count(r, "deferred")).toBe(4);
  });

  it("o mesmo rascunho em paralelo sai uma vez e não gasta duas vagas", async () => {
    await settings({ ...on, dailyLimit: 2 });
    const a = await draft(day(9)), b = await draft(day(9));
    outbox.length = 0;
    await Promise.all([send(a, day(9)), send(a, day(9))]);
    expect(outbox).toHaveLength(1);
    expect((await send(b, day(9))).status).toBe("sent");
  });

  it("o mesmo endereço não recebe dois envios simultâneos", async () => {
    await settings({ ...on, dailyLimit: 10 });
    const a = await draft(day(10), "mesmo@cliente.test"), b = await draft(day(10), "mesmo@cliente.test");
    outbox.length = 0;
    await Promise.all([send(a, day(10)), send(b, day(10))]);
    expect(outbox).toHaveLength(1);
  });

  it("'aguardar' devolve a vaga; resultado incerto a mantém", async () => {
    await settings({ ...on, dailyLimit: 1 });
    const a = await draft(day(11)), b = await draft(day(11));
    next = { ok: false, kind: "rate_limited", error: "429" };
    expect((await send(a, day(11))).status).toBe("deferred");
    next = { ok: false, kind: "uncertain", error: "timeout" };
    expect((await send(a, day(11))).status).toBe("uncertain");
    expect((await send(b, day(11))).status).toBe("deferred");
  });

  it("pausa e volta para manual impedem o envio automático já enfileirado", async () => {
    await settings({ ...on, mode: "auto", inbound: true, replyTo: "r@in.ageu.test", dailyLimit: 10 });
    await draft(day(12));
    const d = await draft(day(12));
    outbox.length = 0;
    await pg.query("update radar_settings set automations_paused=true where workspace_id=$1", [ws]);
    await sendDue(db, ws, { provider, now: day(12) });
    expect((await send(d, day(12))).status).toBe("deferred");
    await settings({ ...on, mode: "manual", dailyLimit: 10 });
    expect((await sendDraft(db, ws, d, { provider, now: day(12), auto: true })).status).toBe("blocked");
    expect(outbox).toHaveLength(0);
  });
});
