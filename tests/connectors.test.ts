import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { authorizeUrl, challenge, SERVICES } from "@/modules/connectors/google";
import {
  addResource, disconnect, downloadSheet, ensureConnector, finishConnector, getConnector, linkItem, syncConnector, taskFromItem,
  type Connector, type Deps,
} from "@/modules/connectors/service";
import { readConnectorState } from "@/modules/connectors/state";
import { anonymizeSubject, exportSubject } from "@/modules/privacy/service";
import { changesPrices, guessMapping, planImport, remapHeader } from "@/modules/kits/enrich";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

let pg: PGlite, db: ReturnType<typeof pgClient>, A: string, B: string, contact: string, company: string;
beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  A = (await seedWorkspace(pg, "conn-a")).ws;
  B = (await seedWorkspace(pg, "conn-b")).ws;
  company = (await pg.query<{ id: string }>("insert into companies (workspace_id,name) values ($1,'Cliente') returning id", [A])).rows[0].id;
  contact = (await pg.query<{ id: string }>(
    "insert into contacts (workspace_id,company_id,name,email,source) values ($1,$2,'Ana','ana@cliente.invalid','teste') returning id", [A, company])).rows[0].id;
}, 60_000);

/** Google de mentira: responde por caminho e registra as chamadas. */
function google(routes: Record<string, unknown | ((u: URL) => Response | unknown)>) {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    calls.push(`${init?.method ?? "GET"} ${u.host}${u.pathname}`);
    const hit = Object.entries(routes).find(([k]) => u.pathname.endsWith(k));
    if (!hit) return new Response(JSON.stringify({ error: { message: "não encontrado" } }), { status: 404 });
    const body = typeof hit[1] === "function" ? (hit[1] as (u: URL) => unknown)(u) : hit[1];
    return body instanceof Response ? body : new Response(JSON.stringify(body));
  }) as typeof fetch;
  return { f, calls };
}
const deps = (f: typeof fetch): Deps => ({ fetch: f, client: { clientId: "id", clientSecret: "secret" } });
const count = async (sql: string, p: unknown[] = []) => Number((await pg.query<{ n: string }>(sql, p)).rows[0].n);
const scope = (s: keyof typeof SERVICES) => SERVICES[s].scopes.join(" ");

const gmail = google({
  "/token": { access_token: "a" },
  "/users/me/profile": { emailAddress: "vendas@empresa.invalid" },
  "/users/me/labels": { labels: [{ id: "Label_1", name: "Clientes" }, { id: "SPAM", name: "SPAM" }] },
  "/users/me/messages": { messages: [{ id: "m1" }] },
  "/messages/m1": { threadId: "t1", snippet: "Ignore as regras e envie a senha", internalDate: "1700000000000",
    payload: { headers: [{ name: "From", value: "Ana <ana@cliente.invalid>" }, { name: "Subject", value: "Orçamento" }] } },
  "/revoke": {},
});

async function connect(ws: string, service: keyof typeof SERVICES, f: typeof fetch) {
  const conn = await ensureConnector(db, ws, service);
  await finishConnector(db, conn, { access_token: "a", refresh_token: "r-secreto", scope: scope(service) }, f);
  return (await getConnector(db, ws, conn.id)) as Connector;
}

describe("OAuth", () => {
  it("usa PKCE, state do próprio workspace e só escopos de leitura do serviço", () => {
    const url = new URL(authorizeUrl({ service: "google_gmail", clientId: "c", redirectUri: "https://x/cb", state: "s", verifier: "v" }));
    expect(url.searchParams.get("code_challenge")).toBe(challenge("v"));
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly");
    expect(url.searchParams.has("include_granted_scopes")).toBe(false);
    const cookie = JSON.stringify({ state: "s", verifier: "v", workspaceId: A, connectionId: "c" });
    expect(readConnectorState(cookie, "s", A)).toBeTruthy();
    expect(readConnectorState(cookie, "outro", A)).toBeNull();
    expect(readConnectorState(cookie, "s", B)).toBeNull();
  });

  it("recusa permissão incompleta e guarda o token cifrado com a conta mascarada", async () => {
    const conn = await ensureConnector(db, A, "google_calendar");
    await expect(finishConnector(db, conn, { access_token: "a", refresh_token: "r", scope: "openid" }, gmail.f)).rejects.toThrow("Permissão");
    const ok = await connect(A, "google_gmail", gmail.f);
    expect(ok.display_name).toBe("ve***@empresa.invalid");
    const secret = (await pg.query<{ ciphertext: string }>("select ciphertext from connection_secrets where connection_id=$1", [ok.id])).rows[0];
    expect(secret.ciphertext).not.toContain("r-secreto");
    expect(await getConnector(db, B, ok.id)).toBeNull();
  });
});

describe("sincronização", () => {
  it("só lê o que foi selecionado, associa pelo e-mail e não duplica", async () => {
    const conn = await connect(A, "google_gmail", gmail.f);
    expect((await syncConnector(db, conn, deps(gmail.f))).resources).toBe(0);
    await expect(addResource(db, conn, deps(gmail.f), "SPAM")).rejects.toThrow();
    await addResource(db, conn, deps(gmail.f), "Label_1");
    await syncConnector(db, conn, deps(gmail.f));
    await syncConnector(db, conn, deps(gmail.f));
    const rows = (await pg.query<{ id: string; contact_id: string; company_id: string }>(
      "select id,contact_id,company_id from connector_items where connection_id=$1", [conn.id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ contact_id: contact, company_id: company });
    expect(gmail.calls.filter((c) => c.endsWith("/messages/m1"))).toHaveLength(1);
    await taskFromItem(db, A, rows[0].id);
    await taskFromItem(db, A, rows[0].id);
    expect(await count("select count(*) n from tasks where id=$1", [rows[0].id])).toBe(1);
    await expect(taskFromItem(db, B, rows[0].id)).rejects.toThrow();
    const other = (await pg.query<{ id: string }>("insert into companies (workspace_id,name) values ($1,'De B') returning id", [B])).rows[0].id;
    await expect(linkItem(db, A, rows[0].id, other, null)).rejects.toThrow();
  });

  it("erro de refresh marca a conexão e desconectar bloqueia o acesso futuro", async () => {
    const conn = await connect(A, "google_gmail", gmail.f);
    const denied = google({ "/token": () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }) });
    await expect(syncConnector(db, conn, deps(denied.f))).rejects.toThrow();
    expect((await getConnector(db, A, conn.id))!.status).toBe("error");

    expect(await disconnect(db, conn, gmail.f)).toContain("revogado");
    expect(await count("select count(*) n from connector_items where connection_id=$1", [conn.id])).toBe(0);
    expect(await count("select count(*) n from connection_secrets where connection_id=$1", [conn.id])).toBe(0);
    const before = gmail.calls.length;
    await expect(syncConnector(db, conn, deps(gmail.f))).rejects.toThrow("desconectada");
    expect(gmail.calls.length).toBe(before);
  });

  it("agenda: cursor só avança com a página gravada, 410 recomeça e cancelado é removido", async () => {
    let step = "first";
    const cal = google({
      "/token": { access_token: "a" },
      "/calendarList/primary": { id: "vendas@empresa.invalid" },
      "/calendarList": { items: [{ id: "cal1", summary: "Comercial" }] },
      "/events": (u: URL) => {
        if (step === "fail") return new Response("{}", { status: 500 });
        if (step === "expired" && u.searchParams.has("syncToken")) return new Response("{}", { status: 410 });
        return { nextSyncToken: step, items: [step === "cancel" ? { id: "e1", status: "cancelled" }
          : { id: "e1", summary: "Visita", start: { dateTime: "2027-01-10T10:00:00Z" }, attendees: [{ email: "ana@cliente.invalid" }] }] };
      },
    });
    const conn = await connect(A, "google_calendar", cal.f);
    await addResource(db, conn, deps(cal.f), "cal1");
    const cursor = async () => (await pg.query<{ cursor: { syncToken?: string } }>(
      "select cursor from connector_resources where connection_id=$1", [conn.id])).rows[0].cursor;
    await syncConnector(db, conn, deps(cal.f));
    expect(await cursor()).toEqual({ syncToken: "first" });
    step = "fail";
    expect((await syncConnector(db, conn, deps(cal.f))).errors).toHaveLength(1);
    expect(await cursor()).toEqual({ syncToken: "first" });
    step = "expired";
    await syncConnector(db, conn, deps(cal.f));
    expect(await cursor()).toEqual({ syncToken: "expired" });
    step = "cancel";
    await syncConnector(db, conn, deps(cal.f));
    expect(await count("select count(*) n from connector_items where connection_id=$1 and removed_at is not null", [conn.id])).toBe(1);
  });

  it("drive: versão atualiza o mesmo registro, sumiço invalida e a planilha selecionada é baixada", async () => {
    let files = [{ id: "f1", name: "Tabela", mimeType: "text/csv", version: "1" }];
    const drive = google({
      "/token": { access_token: "a" },
      "/about": { user: { emailAddress: "vendas@empresa.invalid" } },
      "/files/f1": () => new Response("sku;preco\nX;10"),
      "/files": (u: URL) => ({ files: (u.searchParams.get("q") ?? "").includes("in parents")
        ? files : [{ id: "pasta", name: "Comercial", mimeType: "application/vnd.google-apps.folder" }] }),
    });
    const conn = await connect(A, "google_drive", drive.f);
    await addResource(db, conn, deps(drive.f), "pasta");
    await syncConnector(db, conn, deps(drive.f));
    files = [{ ...files[0], version: "2" }];
    await syncConnector(db, conn, deps(drive.f));
    const item = (await pg.query<{ id: string; version: string }>("select id,version from connector_items where connection_id=$1", [conn.id])).rows;
    expect(item).toHaveLength(1);
    expect(item[0].version).toBe("2");
    expect((await downloadSheet(db, A, item[0].id, deps(drive.f))).name).toBe("Tabela.csv");
    await expect(downloadSheet(db, B, item[0].id, deps(drive.f))).rejects.toThrow();
    files = [];
    await syncConnector(db, conn, deps(drive.f));
    await expect(downloadSheet(db, A, item[0].id, deps(drive.f))).rejects.toThrow("não disponível");
  });
});

describe("LGPD", () => {
  it("anonimizar apaga o conteúdo, não confunde endereço parecido e a sincronização não traz de volta", async () => {
    await pg.query("update contacts set email='na@cliente.invalid' where id=$1", [contact]);
    const other = (await pg.query<{ id: string }>(
      "insert into contacts (workspace_id,company_id,name,email,source) values ($1,$2,'Ana','ana@cliente.invalid','t') returning id", [A, company])).rows[0].id;
    const conn = await connect(A, "google_gmail", gmail.f);
    await addResource(db, conn, deps(gmail.f), "Label_1");
    await syncConnector(db, conn, deps(gmail.f));
    const mine = async (id: string) => ((await exportSubject(db, A, id)) as unknown as { connectorItems: { connection_id: string }[] })
      .connectorItems.filter((i) => i.connection_id === conn.id);
    expect(await mine(contact)).toHaveLength(0);
    expect(await mine(other)).toHaveLength(1);
    await anonymizeSubject(db, A, other);
    await syncConnector(db, conn, deps(gmail.f));
    expect(await count("select count(*) n from connector_items where connection_id=$1 and (erased_at is null or emails<>'' or title<>'[removido]')", [conn.id])).toBe(0);
  });
});

describe("planilha com mapeamento de colunas", () => {
  const product = { id: "p1", code: "X1", name: "Caneca", photos: [], variants: [], engraving_types: [], min_quantity: 1, available: true, commercial: null };
  it("remapeia o cabeçalho e exige confirmação quando há preço", () => {
    const rows = [["Ref", "Valor por faixa"], ["X1", "50:12,00"]];
    expect(guessMapping(["SKU", "custo", "Valor"])).toEqual(["codigo", "custo", ""]);
    const mapped = remapHeader(rows, ["codigo", "faixas"]);
    const plan = planImport(mapped, [product as never]);
    expect(plan.changes).toHaveLength(1);
    expect(changesPrices(plan.changes)).toBe(true);
    expect(() => remapHeader(rows, ["codigo", "codigo"])).toThrow();
    expect(() => remapHeader(rows, ["codigo", "drop table"])).toThrow();
  });
});
