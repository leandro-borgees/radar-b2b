/** R38-10: escrita opcional no Google. Google de mentira; nenhuma chamada real. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { authorizeUrl, WRITE_SERVICES } from "@/modules/connectors/google";
import { disconnect, ensureConnector, finishConnector, getConnector, type Connector } from "@/modules/connectors/service";
import { approveWrite, checkDraft, getWrite, mime, prepareWrite, proposeChange, writeFetch } from "@/modules/connectors/write";
import { anonymizeSubject, exportSubject } from "@/modules/privacy/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

let pg: PGlite, db: SupabaseClient, ws: string, user: string, contact: string;
beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "gw"));
  contact = (await pg.query<{ id: string }>("insert into contacts (workspace_id,name,email,source) values ($1,'Ana','ana@cliente.invalid','teste') returning id", [ws])).rows[0].id;
}, 60_000);

/** Agenda e rascunhos em memória. `fail` derruba a próxima escrita depois de aplicada. */
function google() {
  const events = new Map<string, Record<string, unknown>>(), drafts: string[] = [], calls: string[] = [];
  const state = { dropResponse: false, busy: [] as Record<string, unknown>[] };
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input)), method = init?.method ?? "GET";
    calls.push(`${method} ${u.pathname}${u.search}`);
    if (u.pathname.endsWith("/token")) return json({ access_token: "a" });
    if (u.pathname.endsWith("/profile")) return json({ emailAddress: "vendas@empresa.invalid" });
    if (u.pathname.endsWith("/calendarList/primary")) return json({ id: "vendas@empresa.invalid" });
    const body = init?.body && !(init.body instanceof URLSearchParams) ? JSON.parse(String(init.body)) : null;
    let answer: Response;
    if (u.pathname.includes("/drafts")) {
      if (method === "GET") return json({ drafts: drafts.length ? [{ id: "d1" }] : [] });
      drafts.push(body.message.raw);
      answer = json({ id: "d1" });
    } else {
      const id = u.pathname.split("/events/")[1];
      if (method === "GET") return id ? (events.has(id) ? json(events.get(id)) : json({}, 404)) : json({ items: state.busy });
      if (method === "POST") {
        if (events.has(body.id)) return json({ error: { message: "duplicado" } }, 409);
        events.set(body.id, withOffset(body));
      } else if (method === "PATCH") events.set(id, withOffset({ ...events.get(id), ...body }));
      else events.set(id, { ...events.get(id), status: "cancelled" });
      answer = method === "DELETE" ? new Response(null, { status: 204 }) : json({});
    }
    if (state.dropResponse) { state.dropResponse = false; throw new Error("conexão caiu"); }
    return answer;
  }) as typeof fetch;
  return { f, calls, events, drafts, state, deps: { fetch: f, client: { clientId: "id", clientSecret: "s" } } };
}
// A agenda devolve a hora com o fuso; São Paulo é -03:00.
const withOffset = (b: Record<string, unknown>) => ({ ...b, start: { dateTime: `${(b.start as { dateTime: string }).dateTime}-03:00` } });

const g = google();
async function connect(service: keyof typeof WRITE_SERVICES) {
  const conn = await ensureConnector(db, ws, service);
  await finishConnector(db, conn, { access_token: "a", refresh_token: "r", scope: WRITE_SERVICES[service].scopes.join(" ") }, g.f);
  return (await getConnector(db, ws, conn.id)) as Connector;
}
const event = { summary: "Visita", start: "2027-03-10T10:00", end: "2027-03-10T11:00", timeZone: "America/Sao_Paulo" };
const mail = { to: ["ana@cliente.invalid"], subject: "Proposta ção", body: "Olá" };
const approve = async (id: string) => approveWrite(db, ws, user, id, (await getWrite(db, ws, id)).payload_hash, g.deps);

describe("escrita no Google", () => {
  it("nasce desligada, com escopo próprio e sem caminho de envio", async () => {
    await connect("google_gmail_write");
    await connect("google_calendar_write");
    expect(authorizeUrl({ service: "google_gmail_write", clientId: "c", redirectUri: "r", state: "s", verifier: "v" })).toContain("gmail.compose");
    const id = await prepareWrite(db, ws, user, "gmail_draft", mail);
    delete process.env.ALLOW_LIVE_GOOGLE_WRITES;
    const before = g.calls.length;
    await expect(approve(id)).rejects.toThrow("desligada");
    expect(g.calls.length).toBe(before);
    const f = writeFetch(db, ws, g.f);
    for (const path of ["drafts/send", "messages/send"]) {
      await expect(f(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { method: "POST" })).rejects.toThrow("não permitida");
    }
    expect(g.calls.length).toBe(before);
  });

  it("cria rascunho uma vez, sem enviar, e confere o incerto sem recriar", async () => {
    process.env.ALLOW_LIVE_GOOGLE_WRITES = "true";
    const id = await prepareWrite(db, ws, user, "gmail_draft", mail);
    await expect(approveWrite(db, ws, user, id, "outro", g.deps)).rejects.toThrow("mudou");
    g.state.dropResponse = true;
    await expect(approve(id)).rejects.toThrow("incerto");
    await expect(approve(id)).rejects.toThrow("não está aguardando");
    expect(await checkDraft(db, ws, id, g.deps)).toBe("O rascunho existe no Gmail.");
    expect((await getWrite(db, ws, id)).state).toBe("done");
    expect(g.drafts).toHaveLength(1);
    expect(g.calls.some((c) => c.includes("/send"))).toBe(false);
    expect(mime(id, mail)).toContain("Subject: =?UTF-8?B?");
    await expect(prepareWrite(db, ws, user, "gmail_draft", { ...mail, subject: "a\r\nBcc: x@y.invalid" })).rejects.toThrow("quebra");
  });

  it("cria, altera e cancela evento próprio, idempotente e confirmado, sem convidar", async () => {
    await expect(prepareWrite(db, ws, user, "calendar_event", { ...event, attendees: ["x@y.invalid"] })).rejects.toThrow("autorize o convite");
    const id = await prepareWrite(db, ws, user, "calendar_event", event);
    g.state.busy = [{ id: "outro", status: "confirmed" }];
    await expect(approve(id)).rejects.toThrow("Há outro compromisso");
    g.state.busy = [];
    await proposeChange(db, ws, id, { action: "update", payload: event });
    g.state.dropResponse = true;
    await expect(approve(id)).rejects.toThrow("incerto");
    await approve(id);
    expect(g.events.size).toBe(1);
    expect(g.calls.filter((c) => c.startsWith("POST") && c.includes("/events")).every((c) => c.includes("sendUpdates=none"))).toBe(true);
    await proposeChange(db, ws, id, { action: "update", payload: { ...event, summary: "Visita nova" } });
    await approve(id);
    await proposeChange(db, ws, id, { action: "cancel" });
    expect(await approve(id)).toContain("cancelado");
    expect([...g.events.values()][0]).toMatchObject({ summary: "Visita nova", status: "cancelled" });
  });

  it("envio incerto da agenda editado e cancelado alcança o remoto; envio parado sai de 'sending'", async () => {
    const id = await prepareWrite(db, ws, user, "calendar_event", event);
    g.state.dropResponse = true;
    await expect(approve(id)).rejects.toThrow("incerto");
    await proposeChange(db, ws, id, { action: "update", payload: { ...event, summary: "Outro nome" } });
    await proposeChange(db, ws, id, { action: "cancel" });
    expect(await getWrite(db, ws, id)).toMatchObject({ state: "draft", action: "cancel" });
    await pg.query("update google_writes set state='sending', updated_at=now() - interval '5 minutes' where id=$1", [id]);
    expect((await getWrite(db, ws, id)).state).toBe("uncertain");
    expect(await approve(id)).toContain("cancelado");
  });

  it("respeita a pausa de emergência de integrações", async () => {
    const id = await prepareWrite(db, ws, user, "calendar_event", event);
    await pg.query("insert into emergency_stops (workspace_id,channels) values ($1,'{integrations}')", [ws]);
    const before = g.calls.length;
    await expect(approve(id)).rejects.toThrow("emergência");
    expect(g.calls.length).toBe(before);
    await pg.query("delete from emergency_stops where workspace_id=$1", [ws]);
  });

  it("entra na privacidade e é apagado ao revogar", async () => {
    expect((await exportSubject(db, ws, contact) as { googleWrites: unknown[] }).googleWrites.length).toBeGreaterThan(0);
    await anonymizeSubject(db, ws, contact);
    expect((await pg.query("select 1 from google_writes where payload::text like '%ana@cliente%'")).rows).toHaveLength(0);
    const conn = (await pg.query<{ id: string }>("select id from connections where workspace_id=$1 and provider='google_calendar_write'", [ws])).rows[0];
    await disconnect(db, (await getConnector(db, ws, conn.id))!, g.f);
    expect((await pg.query("select 1 from google_writes where connection_id=$1", [conn.id])).rows).toHaveLength(0);
  });

  it("sem a 0062, recusa escrever", async () => {
    await pg.exec("drop table google_writes");
    await expect(prepareWrite(db, ws, user, "gmail_draft", mail)).rejects.toThrow("0062");
  });
});
