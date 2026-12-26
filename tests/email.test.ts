import { createHmac } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseEvent, resend, verifyWebhook, type EmailProvider, type Mail, type SendResult } from "@/modules/cadence/provider";
import { applyEvent, deliveryStatus, readToken, receiveEvent, sendDraft, sendDue, unsubscribe, unsubscribeToken } from "@/modules/cadence/send";
import { advanceDue, autoEnroll, ensureDefaultCadences, saveDraft } from "@/modules/cadence/service";
import { sha256 } from "@/lib/crypto";
import { parseSettings } from "@/modules/cadence/settings";
import { DEFAULT_CALENDAR, slaDueAt } from "@/modules/scoring/sla";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

describe("expediente, fuso e feriados", () => {
  const tz = "America/Sao_Paulo";
  it("pula fim de semana, feriado nacional, Sexta-feira Santa e feriado local", () => {
    // Quinta 31/12/2026 17:50 -> 01/01 é feriado, 02-03 fim de semana.
    expect(slaDueAt("2026-12-31T20:50:00Z", tz)).toBe("2027-01-04T12:05:00.000Z");
    // Sexta-feira Santa de 2027: 26/03.
    expect(slaDueAt("2027-03-26T13:00:00Z", tz)).toBe("2027-03-29T12:15:00.000Z");
    expect(slaDueAt("2027-01-04T13:00:00Z", tz, { ...DEFAULT_CALENDAR, holidays: ["2027-01-04"], minutes: 30 })).toBe("2027-01-05T12:30:00.000Z");
  });
  it("configuração ausente ou inválida fica desligada", () => {
    expect(parseSettings({}).email.mode).toBe("off");
    expect(parseSettings({ email: { mode: "auto", dailyLimit: 9999 } }).email.mode).toBe("off");
    expect(parseSettings(null).autoEnroll).toBe(false);
    expect(parseSettings({ sla: { startHour: 20, endHour: 8 } }).calendar).toEqual(DEFAULT_CALENDAR);
  });
});

describe("provedor e assinatura", () => {
  const key = Buffer.from("segredo-de-teste");
  const secret = `whsec_${key.toString("base64")}`;
  const at = 1_800_000_000;
  const headers = (body: string, ts = at) => new Headers({ "svix-id": "m1", "svix-timestamp": String(ts),
    "svix-signature": `v1,errada v1,${createHmac("sha256", key).update(`m1.${ts}.${body}`).digest("base64")}` });
  it("aceita só corpo íntegro, segredo presente e horário recente", () => {
    expect(verifyWebhook("{}", headers("{}"), secret, at * 1000)).toBe(true);
    expect(verifyWebhook("{ }", headers("{}"), secret, at * 1000)).toBe(false);
    expect(verifyWebhook("{}", headers("{}"), "", at * 1000)).toBe(false);
    expect(verifyWebhook("{}", headers("{}", at - 600), secret, at * 1000)).toBe(false);
  });
  it("envia com chave de idempotência e separa recusado, aguardar e incerto", async () => {
    let seen: RequestInit | undefined;
    const fake = (status: number, body: object) => resend("re_teste", (async (_: unknown, init?: RequestInit) => {
      seen = init;
      return Response.json(body, { status });
    }) as typeof fetch);
    const mail: Mail = { from: "a@x.test", to: "b@y.test", subject: "s", text: "t", idempotencyKey: "k1" };
    expect(await fake(200, { id: "p1" }).send(mail)).toEqual({ ok: true, id: "p1" });
    expect(new Headers(seen!.headers).get("idempotency-key")).toBe("k1");
    for (const [status, kind] of [[422, "rejected"], [429, "rate_limited"], [500, "uncertain"]] as const) {
      expect(await fake(status, {}).send(mail)).toMatchObject({ ok: false, kind });
    }
  });
});

describe("envio com provedor simulado", () => {
  let pg: PGlite, db: SupabaseClient, ws: string, stages: Record<string, string>;
  const outbox: Mail[] = [];
  let next: SendResult | null = null;
  const provider: EmailProvider = { name: "fake", allowsCold: false, async send(m) {
    outbox.push(m);
    const r = next ?? { ok: true as const, id: `p${outbox.length}` };
    next = null;
    return r;
  } };
  // Segunda-feira, 11h em São Paulo.
  const now = new Date("2027-03-08T14:00:00Z");
  const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql + " returning id", p)).rows[0].id;
  const row = async (id: string) => (await pg.query<{ status: string; context: Record<string, unknown> }>(
    "select status,context from outreach_messages where id=$1", [id])).rows[0];
  const settings = (email: object, extra: object = {}) => pg.query(
    "insert into radar_settings (workspace_id,channels) values ($1,$2) on conflict (workspace_id) do update set channels=$2",
    [ws, JSON.stringify({ email, ...extra })]);
  const on = { mode: "manual", fromEmail: "vendas@ageu.test", fromName: "Ageu", footer: "Ageu Brindes, Barueri/SP", replyTo: "r@in.ageu.test", inbound: true };

  let n = 0;
  async function draft(o: { inbound?: boolean; purpose?: string } = {}) {
    const email = `p${++n}@cliente.test`;
    const c = await one("insert into contacts (workspace_id,name,email,source) values ($1,'Ana',$2,'t')", [ws, email]);
    const opp = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id,inbound_at) values ($1,$2,$3,'r',$4,$5)",
      [ws, stages.open, email, c, o.inbound === false ? null : now.toISOString()]);
    const id = await one("insert into outreach_messages (workspace_id,opportunity_id,contact_id,channel,subject,body,context) values ($1,$2,$3,'email','Oi','Texto',$4)",
      [ws, opp, c, JSON.stringify({ purpose: o.purpose ?? "inbound" })]);
    return { id, c, opp, email };
  }
  const send = (id: string, p: EmailProvider | null = provider, at = now) => sendDraft(db, ws, id, { provider: p, now: at });
  const event = (type: string, id: string, extra: object = {}) => parseEvent({ type, data: { tags: { outreach_id: id }, ...extra } });

  beforeAll(async () => {
    pg = await freshDb();
    ({ ws } = await seedWorkspace(pg, "mail"));
    db = pgClient(pg);
    stages = { open: await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Oportunidade','open',1)", [ws]) };
  });

  it("desligado por padrão; sem provedor só simula e não conta como envio", async () => {
    const d = await draft();
    expect((await send(d.id)).status).toBe("blocked");
    await settings(on);
    expect((await send(d.id, null)).status).toBe("simulated");
    expect((await row(d.id)).status).toBe("draft");
    expect(deliveryStatus(await row(d.id))).toBe("simulated");
    expect(outbox).toHaveLength(0);
  });

  it("fiscal por IA: não roda sem envio de verdade, não recebe o nome, segura o automático e não solta na repetição", async () => {
    await settings(on);
    const d = await draft();
    await pg.query("update outreach_messages set body='Olá Ana, fechado para você.' where id=$1", [d.id]);
    const review = vi.fn(async (text: string) => ({ status: "achados" as const, issues: [{ excerpt: "fechado", reason: text }] }));
    const go = (p: EmailProvider | null, at = now) => sendDraft(db, ws, d.id, { provider: p, now: at, auto: false, review });
    await go(null);
    await go(provider, new Date("2027-03-07T14:00:00Z"));
    expect(review).not.toHaveBeenCalled();
    const before = outbox.length;
    await settings({ ...on, mode: "auto" });
    const held = await sendDraft(db, ws, d.id, { provider, now, auto: true, review });
    expect(held.status).toBe("blocked");
    expect(review.mock.calls[0][0]).not.toContain("Ana");
    // A IA "muda de ideia": o que ficou retido continua retido, sem nova chamada.
    review.mockImplementation(async () => ({ status: "achados", issues: [] }));
    expect((await sendDraft(db, ws, d.id, { provider, now, auto: true, review })).status).toBe("blocked");
    expect(review).toHaveBeenCalledTimes(1);
    expect(outbox.length).toBe(before);
  });

  it("edição no meio do envio: o texto conferido não é o gravado, então nada sai", async () => {
    await settings(on);
    const d = await draft();
    const before = outbox.length;
    const review = async () => {
      expect((await saveDraft(db, ws, d.id, "Texto novo", sha256("Texto"))).ok).toBe(true);
      return { status: "sem_achados" as const, issues: [] };
    };
    expect((await sendDraft(db, ws, d.id, { provider, now, review })).status).toBe("deferred");
    expect(outbox.length).toBe(before);
    expect((await row(d.id)).status).toBe("draft");
    // Tela aberta antes da mudança não sobrescreve.
    expect(await saveDraft(db, ws, d.id, "Outro", sha256("Texto"))).toMatchObject({ ok: false });
  });

  it("e-mail frio é recusado, mesmo rotulado como inbound", async () => {
    await settings(on);
    for (const purpose of ["prospecting", "inbound", "proposal", "repurchase"]) {
      const d = await draft({ inbound: false, purpose });
      expect((await send(d.id)).reason).toContain("sem relação prévia");
    }
    expect(outbox).toHaveLength(0);
  });

  it("envia uma vez, com descadastro, e registra entrega e resposta sem repetir evento", async () => {
    await settings(on);
    const d = await draft();
    expect((await send(d.id)).status).toBe("sent");
    expect((await send(d.id)).status).toBe("blocked");
    expect(outbox).toHaveLength(1);
    expect(outbox[0].text).toContain("/api/public/unsubscribe?t=");
    expect(outbox[0].replyTo).toBe(`r+${d.id}@in.ageu.test`);
    expect(await receiveEvent(db, "e1", event("email.delivered", d.id, { email_id: "p1" }), now)).toBe(true);
    expect(await receiveEvent(db, "e1", event("email.delivered", d.id, { email_id: "p1" }), now)).toBe(false);
    expect(deliveryStatus(await row(d.id))).toBe("delivered");
    // Domínio de resposta de outra operação não entra.
    expect(await applyEvent(db, parseEvent({ type: "email.received", data: { from: d.email, to: [`r+${d.id}@outro.test`] } }), now)).toBe(false);
    await applyEvent(db, parseEvent({ type: "email.received", data: { from: d.email, to: [`r+${d.id}@in.ageu.test`] } }), now);
    expect((await row(d.id)).status).toBe("replied");
    await applyEvent(db, event("email.delivered", d.id), now);
    expect((await row(d.id)).status).toBe("replied");
  });

  it("horário, limite diário, recusa do provedor e incerteza", async () => {
    await settings({ ...on, dailyLimit: 3 });
    const d = await draft();
    expect((await send(d.id, provider, new Date("2027-03-07T14:00:00Z"))).status).toBe("deferred");
    next = { ok: false, kind: "rate_limited", error: "429" };
    expect((await send(d.id)).status).toBe("deferred");
    expect((await row(d.id)).status).toBe("draft");
    next = { ok: false, kind: "uncertain", error: "timeout" };
    expect((await send(d.id)).status).toBe("uncertain");
    expect(deliveryStatus(await row(d.id))).toBe("uncertain");
    expect((await send(d.id)).status).toBe("blocked");
    const e = await draft();
    next = { ok: false, kind: "rejected", error: "422" };
    expect((await send(e.id)).status).toBe("failed");
    expect((await send((await draft()).id)).reason).toContain("Limite diário");
  });

  it("bounce, reclamação e link de descadastro suprimem", async () => {
    await settings({ ...on, dailyLimit: 200 });
    const suppressed = async (email: string) => (await pg.query("select 1 from suppressions where workspace_id=$1 and value=$2", [ws, email])).rows.length > 0;
    const a = await draft(), b = await draft(), c = await draft();
    for (const x of [a, b, c]) expect((await send(x.id)).status).toBe("sent");
    await applyEvent(db, event("email.bounced", a.id, { bounce: { type: "Transient" } }), now);
    expect(await suppressed(a.email)).toBe(false);
    await applyEvent(db, event("email.bounced", a.id, { bounce: { type: "Permanent" } }), now);
    expect((await row(a.id)).status).toBe("bounced");
    expect(await suppressed(a.email)).toBe(true);
    await applyEvent(db, event("email.complained", b.id), now);
    expect(await suppressed(b.email)).toBe(true);
    const token = unsubscribeToken(ws, c.c, c.id);
    expect(readToken(token.slice(0, -2) + "xx")).toBeNull();
    expect(await unsubscribe(db, token, now)).toBe(true);
    expect(await suppressed(c.email)).toBe(true);
    expect(deliveryStatus(await row(c.id))).toBe("unsubscribed");
  });

  it("inscreve só o elegível, uma vez, e o automático envia o passo de cadência", async () => {
    await ensureDefaultCadences(db, ws);
    await pg.query("delete from outreach_messages where workspace_id=$1", [ws]);
    await pg.query("delete from opportunities where workspace_id=$1", [ws]);
    const good = await draft();
    const cold = await draft({ inbound: false });
    await pg.query("delete from outreach_messages where workspace_id=$1", [ws]);
    expect((await autoEnroll(db, ws, 10, now)).enrolled).toBe(1);
    expect((await autoEnroll(db, ws, 10, now)).enrolled).toBe(0);
    const later = new Date("2027-03-09T14:00:00Z");
    expect((await advanceDue(db, ws, later)).created).toBe(1);
    await settings({ ...on, mode: "auto", inbound: false, dailyLimit: 200 });
    const before = outbox.length;
    expect((await sendDue(db, ws, { provider, now: later })).sent).toBe(0);
    await settings({ ...on, mode: "auto", dailyLimit: 200 });
    expect((await sendDue(db, ws, { provider, now: later })).sent).toBe(1);
    expect(outbox[before].to).toBe(good.email);
    expect(outbox.some((m) => m.to === cold.email)).toBe(false);
    const task = await pg.query("select 1 from tasks where workspace_id=$1 and opportunity_id=$2 and done_at is not null", [ws, good.opp]);
    expect(task.rows).toHaveLength(1);
  });
});
