import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { cleanText, readMail } from "@/modules/connectors/content";
import { SERVICES, type Service } from "@/modules/connectors/google";
import {
  addResource, disconnect, ensureConnector, finishConnector, getConnector, linkItem, linkMeeting, meetingLinks, removeResource,
  syncConnector, syncReminders, taskFromItem, testConnector, type Connector, type Deps,
} from "@/modules/connectors/service";
import { anonymizeSubject } from "@/modules/privacy/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

let pg: PGlite, db: ReturnType<typeof pgClient>;
beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
}, 60_000);

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
type Handler = (u: URL) => Response;
function fake(handler: Handler) {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    calls.push(u.pathname + u.search);
    if (u.pathname.endsWith("/token")) return reply({ access_token: "a" });
    if (u.pathname.endsWith("/revoke")) return reply({});
    return handler(u);
  }) as typeof fetch;
  return { f, calls };
}
const deps = (f: typeof fetch, now?: Date): Deps => ({ fetch: f, client: { clientId: "id", clientSecret: "s" }, now });
const rows = async <T>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const count = async (sql: string, p: unknown[] = []) => Number((await rows<{ n: string }>(sql, p))[0].n);

async function setup(slug: string, service: Service, f: typeof fetch) {
  const ws = (await seedWorkspace(pg, slug)).ws;
  const company = (await rows<{ id: string }>("insert into companies (workspace_id,name) values ($1,'Cliente') returning id", [ws]))[0].id;
  const contact = (await rows<{ id: string }>(
    "insert into contacts (workspace_id,company_id,name,email,source) values ($1,$2,'Bruna Teixeira','bruna@cliente.invalid','t') returning id", [ws, company]))[0].id;
  const c = await ensureConnector(db, ws, service);
  await finishConnector(db, c, { access_token: "a", refresh_token: "r", scope: SERVICES[service].scopes.join(" ") }, f);
  return { ws, company, contact, conn: (await getConnector(db, ws, c.id)) as Connector };
}

describe("conteúdo não confiável", () => {
  it("vira texto puro, sem invisíveis, com limite e só metadados de anexo", () => {
    const mail = readMail({ mimeType: "multipart/mixed", parts: [
      { mimeType: "text/html", body: { data: b64("<style>x{}</style><p>Oi&nbsp;&amp; até</p><script>alert(1)</script>\u0000\u202E<img src=x onerror=a>") } },
      { mimeType: "application/pdf", filename: "pedido\u202E.pdf", body: { size: 10, attachmentId: "z" } },
    ] });
    expect(mail.body).toBe("Oi & até");
    expect(mail.attachments).toEqual([{ name: "pedido.pdf", mimeType: "application/pdf", size: 10 }]);
    expect(readMail({ mimeType: "text/html", body: { data: b64("<p>Cota&ccedil;&atilde;o do Jo&atilde;o\nSilva</p>") } }).body).toBe("Cotação do João Silva");
    const began = Date.now();
    readMail({ mimeType: "text/html", body: { data: b64("<".repeat(400_000)) } });
    expect(Date.now() - began).toBeLessThan(3000);
    expect(cleanText("x".repeat(30), 10)).toEqual({ text: "xxxxxxxxxx", truncated: true });
  });
});

describe("Gmail", () => {
  const box = new Map<string, { labels: string[]; body: string }>();
  let historyId = "100", history: unknown[] = [], expired = false;
  const gmail = fake((u) => {
    const path = u.pathname.replace(/.*\/users\/me/, "");
    if (path === "/profile") return reply({ emailAddress: "v@empresa.invalid", historyId });
    if (path === "/labels") return reply({ labels: [{ id: "L1", name: "Clientes" }, { id: "L2", name: "Obras" }] });
    if (path === "/messages") {
      return reply({ messages: [...box].filter(([, m]) => m.labels.includes(u.searchParams.get("labelIds")!)).map(([id]) => ({ id })) });
    }
    if (path === "/history") return expired ? reply({}, 404) : reply({ history, historyId });
    const m = box.get(path.split("/").pop()!);
    return m ? reply({ threadId: "t", labelIds: m.labels, internalDate: "1700000000000", payload: {
      mimeType: "text/plain", headers: [{ name: "Subject", value: "Pedido" }, { name: "From", value: "bruna@cliente.invalid" }],
      body: { data: b64(m.body) },
    } }) : reply({}, 404);
  });
  let s: Awaited<ReturnType<typeof setup>>;
  const item = async (id: string) => (await rows<{ removed_at: string | null; erased_at: string | null; data: { body?: string }; resource_id: string }>(
    "select removed_at,erased_at,data,resource_id from connector_items where connection_id=$1 and external_id=$2", [s.conn.id, id]))[0];
  const sync = () => syncConnector(db, s.conn, deps(gmail.f));
  const cursors = async () => (await rows<{ cursor: { historyId?: string } }>(
    "select cursor from connector_resources where connection_id=$1 order by external_id", [s.conn.id])).map((r) => r.cursor.historyId);

  it("lê o corpo, só passa ao histórico sem atraso e completa item antigo", async () => {
    for (let i = 0; i < 60; i++) box.set(`m${i}`, { labels: ["L1"], body: `corpo ${i}` });
    s = await setup("gm", "google_gmail", gmail.f);
    await addResource(db, s.conn, deps(gmail.f), "L1");
    expect((await sync()).errors).toEqual([]);
    expect(await cursors()).toEqual([undefined]);
    await sync();
    expect(await cursors()).toEqual(["100"]);
    expect(await count("select count(*) n from connector_items where connection_id=$1", [s.conn.id])).toBe(60);
    expect((await item("m3")).data.body).toBe("corpo 3");
    // Gravado antes desta versão: sem corpo, é relido numa releitura completa.
    await pg.query("update connector_items set data='{}' where external_id='m3' and connection_id=$1", [s.conn.id]);
    await pg.query("update connector_resources set cursor='{}' where connection_id=$1", [s.conn.id]);
    await sync();
    expect((await item("m3")).data.body).toBe("corpo 3");
  });

  it("histórico: lixeira, restauração, exclusão e troca de rótulo", async () => {
    await addResource(db, s.conn, deps(gmail.f), "L2");
    await sync();
    box.get("m1")!.labels = ["TRASH"];
    box.delete("m2");
    box.get("m4")!.labels = ["L2"];
    history = [{
      labelsAdded: [{ message: { id: "m1" }, labelIds: ["TRASH"] }, { message: { id: "m4" }, labelIds: ["L2"] }],
      messagesDeleted: [{ message: { id: "m2" } }],
      labelsRemoved: [{ message: { id: "m4" }, labelIds: ["L1"] }],
    }];
    historyId = "101";
    const before = gmail.calls.length;
    await sync();
    expect(gmail.calls.slice(before).some((c) => c.includes("/messages?"))).toBe(false);
    expect((await item("m1")).removed_at).not.toBeNull();
    expect((await item("m1")).data.body).toBeUndefined();
    expect((await item("m2")).removed_at).not.toBeNull();
    const l2 = (await rows<{ id: string }>("select id from connector_resources where connection_id=$1 and external_id='L2'", [s.conn.id]))[0].id;
    expect(await item("m4")).toMatchObject({ removed_at: null, resource_id: l2 });
    box.get("m1")!.labels = ["L1"];
    history = [{ labelsRemoved: [{ message: { id: "m1" }, labelIds: ["TRASH"] }] }];
    await sync();
    expect((await item("m1")).data.body).toBe("corpo 1");
    expect(await cursors()).toEqual(["101", "101"]);
  });

  it("histórico vencido relê o rótulo e marca o que sumiu", async () => {
    expired = true;
    history = [];
    box.delete("m5");
    await sync();
    expect((await item("m5")).removed_at).not.toBeNull();
    expect((await item("m6")).removed_at).toBeNull();
    expired = false;
  });

  it("anonimizar alcança corpo que só cita o titular e as tarefas derivadas", async () => {
    box.set("x1", { labels: ["L1"], body: "Falar com Bruna\nTeixeira amanhã" });
    await pg.query("update connector_resources set cursor='{}' where connection_id=$1", [s.conn.id]);
    await sync();
    const id = (await rows<{ id: string }>("select id from connector_items where connection_id=$1 and external_id='x1'", [s.conn.id]))[0].id;
    await pg.query("update connector_items set emails='',contact_id=null,company_id=null,title='Obra' where id=$1", [id]);
    await taskFromItem(db, s.ws, id);
    await anonymizeSubject(db, s.ws, s.contact);
    expect(await count("select count(*) n from connector_items where workspace_id=$1 and data::text ilike '%teixeira%'", [s.ws])).toBe(0);
    expect((await item("x1")).erased_at).not.toBeNull();
    expect((await rows<{ title: string }>("select title from tasks where id=$1", [id]))[0].title).toBe("[removido]");
    await sync();
    expect((await item("x1")).data.body).toBeUndefined();
  });
});

describe("Drive", () => {
  let version = "1";
  const drive = fake((u) => {
    if (u.pathname.endsWith("/about")) return reply({ user: { emailAddress: "v@empresa.invalid" } });
    if (u.pathname.endsWith("/d1/export")) return new Response(`Briefing v${version}\u0000`);
    if (u.searchParams.get("q")?.includes("in parents")) {
      return reply({ files: [
        { id: "d1", name: "Briefing", mimeType: "application/vnd.google-apps.document", version },
        { id: "p1", name: "Catálogo.pdf", mimeType: "application/pdf", version: "1" },
        { id: "big", name: "Grande.txt", mimeType: "text/plain", version: "1", size: "5000000" },
        { id: "bad", name: "Ruim.txt", mimeType: "text/plain", version: "1" },
      ] });
    }
    if (u.pathname.endsWith("/files/bad")) return reply({}, 500);
    return reply({ files: [{ id: "pasta", name: "Comercial", mimeType: "application/vnd.google-apps.folder" }] });
  });

  it("indexa o texto, não baixa o que não mudou e registra falha por arquivo", async () => {
    const s = await setup("dv", "google_drive", drive.f);
    await addResource(db, s.conn, deps(drive.f), "pasta");
    const sync = async () => expect((await syncConnector(db, s.conn, deps(drive.f))).errors).toEqual([]);
    const data = async () => Object.fromEntries((await rows<{ external_id: string; data: { text?: string; textStatus?: string } }>(
      "select external_id,data from connector_items where connection_id=$1", [s.conn.id])).map((r) => [r.external_id, r.data]));
    await sync();
    await sync();
    expect(drive.calls.filter((c) => c.includes("/d1/export"))).toHaveLength(1);
    expect(await data()).toMatchObject({
      d1: { text: "Briefing v1", textStatus: "indexed" }, p1: { textStatus: "unsupported" },
      big: { textStatus: "too_big" }, bad: { textStatus: "error" },
    });
    version = "2";
    await sync();
    expect((await data()).d1.text).toBe("Briefing v2");
  });
});

describe("Agenda", () => {
  let events: unknown[] = [];
  const cal = fake((u) => {
    if (u.pathname.endsWith("/calendarList/primary")) return reply({ id: "v@empresa.invalid" });
    if (u.pathname.endsWith("/calendarList")) return reply({ items: [{ id: "c1", summary: "Comercial" }] });
    return reply({ items: events, nextSyncToken: "n" });
  });
  const now = new Date("2027-01-01T12:00:00Z");
  let s: Awaited<ReturnType<typeof setup>>;
  const sync = () => syncConnector(db, s.conn, deps(cal.f, now));
  const reminders = () => rows<{ title: string; due_at: Date; done_at: Date | null }>(
    "select title,due_at,done_at from tasks where workspace_id=$1 and dedupe_key like 'calendar:%' order by title", [s.ws]);
  const event = (id: string, start: object, email = "bruna@cliente.invalid") => ({ id, summary: id, start, attendees: [{ email }] });

  it("lembra só o que está ligado ao CRM, acompanha remarcação e cancelamento", async () => {
    s = await setup("ag", "google_calendar", cal.f);
    await addResource(db, s.conn, deps(cal.f), "c1");
    events = [event("visita", { dateTime: "2027-01-10T15:00:00Z" }), event("feira", { date: "2027-01-12" }),
      event("medico", { dateTime: "2027-01-10T15:00:00Z" }, "x@y.invalid"), event("velha", { dateTime: "2026-12-20T15:00:00Z" })];
    await sync();
    await sync();
    expect((await reminders()).map((r) => [r.title, r.due_at.toISOString()])).toEqual([
      ["Agenda: feira", "2027-01-12T12:00:00.000Z"], ["Agenda: visita", "2027-01-10T14:00:00.000Z"],
    ]);
    events = [event("visita", { dateTime: "2027-01-11T15:00:00Z" }), { id: "feira", status: "cancelled" }];
    await sync();
    expect((await reminders()).map((r) => r.due_at.toISOString())).toEqual(["2027-01-11T14:00:00.000Z"]);
    await pg.query("update tasks set done_at=now() where workspace_id=$1", [s.ws]);
    events = [event("visita", { dateTime: "2027-02-01T15:00:00Z" })];
    await sync();
    expect((await reminders())[0].due_at.toISOString()).toBe("2027-01-11T14:00:00.000Z");
    // Vincular à mão também gera o lembrete.
    const id = (await rows<{ id: string }>("select id from connector_items where connection_id=$1 and external_id='medico'", [s.conn.id]))[0].id;
    await linkItem(db, s.ws, id, s.company, null);
    await syncReminders(db, s.ws, s.conn.id, now);
    expect(await reminders()).toHaveLength(2);
  });

  it("liga evento a reunião já registrada, só dentro da operação", async () => {
    const id = (await rows<{ id: string }>("select id from connector_items where connection_id=$1 and external_id='visita'", [s.conn.id]))[0].id;
    const meeting = async (ws: string) => (await rows<{ id: string }>(
      `insert into meetings (workspace_id,title,consent_basis,consent_confirmed,purpose,retention_until,source)
       values ($1,'Visita','own_notes',true,'p','2099-01-01','notes') returning id`, [ws]))[0].id;
    const mine = await meeting(s.ws), other = (await seedWorkspace(pg, "ag-b")).ws;
    await expect(linkMeeting(db, s.ws, id, await meeting(other))).rejects.toThrow("não encontrada");
    await expect(linkMeeting(db, other, id, null)).rejects.toThrow("Evento");
    await linkMeeting(db, s.ws, id, mine);
    expect((await meetingLinks(db, s.ws))!.find((m) => m.id === mine)!.connector_item_id).toBe(id);
    await linkMeeting(db, s.ws, id, null);
    expect((await meetingLinks(db, s.ws))![0].connector_item_id).toBeNull();
    await linkMeeting(db, s.ws, id, mine);
    const resource = (await rows<{ id: string }>("select id from connector_resources where connection_id=$1", [s.conn.id]))[0].id;
    await removeResource(db, s.ws, resource);
    expect(await reminders()).toHaveLength(0);
    expect((await rows("select connector_item_id from meetings where id=$1", [mine]))[0]).toEqual({ connector_item_id: null });
  });

  it("testa a conexão, salva o resultado e desconectar apaga tudo", async () => {
    expect(await testConnector(db, s.conn, deps(cal.f, now))).toMatchObject({ ok: true });
    const config = async () => (await rows<{ config: { account?: string; test?: { ok: boolean } } }>("select config from connections where id=$1", [s.conn.id]))[0].config;
    expect(await config()).toMatchObject({ test: { ok: true } });
    expect((await config()).account).toBeTruthy();
    const wrong = fake(() => reply({ id: "outra@empresa.invalid" }));
    expect((await testConnector(db, s.conn, deps(wrong.f))).message).toContain("outra conta");
    expect(await config()).toMatchObject({ test: { ok: false } });
    expect((await testConnector(db, s.conn, { fetch: cal.f, client: { clientId: "", clientSecret: "" } })).message).toContain("Não configurado");

    await addResource(db, s.conn, deps(cal.f), "c1");
    events = [event("nova", { dateTime: "2027-01-10T15:00:00Z" })];
    await sync();
    expect(await reminders()).toHaveLength(1);
    const manual = (await rows<{ id: string }>("select id from connector_items where connection_id=$1", [s.conn.id]))[0].id;
    await taskFromItem(db, s.ws, manual);
    await disconnect(db, s.conn, cal.f);
    expect(await reminders()).toHaveLength(0);
    expect((await rows<{ title: string }>("select title from tasks where id=$1", [manual]))[0].title).not.toContain("nova");
    expect(await config()).toEqual({});
    expect((await testConnector(db, s.conn, deps(cal.f))).ok).toBe(false);
    expect(await config()).toEqual({});
  });

  it("sem a migração 0049 o restante segue e o vínculo avisa", async () => {
    await pg.exec("alter table public.meetings drop column connector_item_id");
    expect(await meetingLinks(db, s.ws)).toBeNull();
  });
});
