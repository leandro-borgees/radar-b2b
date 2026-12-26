import type { PGlite } from "@electric-sql/pglite";
import { deflateRawSync, deflateSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { DOCX_MIME, documentKind, extractText } from "@/modules/connectors/documents";
import { SERVICES } from "@/modules/connectors/google";
import { addResource, ensureConnector, finishConnector, getConnector, syncConnector, type Connector, type Deps } from "@/modules/connectors/service";
import { anonymizeSubject } from "@/modules/privacy/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

/** ZIP mínimo (sem CRC: o leitor não confere). `declared` permite mentir o tamanho descompactado. */
function zip(name: string, content: string, declared = content.length) {
  const data = deflateRawSync(Buffer.from(content)), n = Buffer.from(name);
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(n.length, 26);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(declared, 24); central.writeUInt16LE(n.length, 28);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length + n.length, 12);
  end.writeUInt32LE(local.length + n.length + data.length, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}
const docx = (body: string) => zip("word/document.xml", `<w:document><w:body>${body}</w:body></w:document>`);
function pdf(content: string, font = "/Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding") {
  const data = deflateSync(Buffer.from(content, "latin1"));
  return Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj << ${font} >> endobj\n2 0 obj << /Length ${data.length} /Filter /FlateDecode >>\nstream\n`),
    data, Buffer.from("\nendstream\nendobj\ntrailer << >>\n%%EOF")]);
}

describe("extração", () => {
  it("DOCX: cola trechos do mesmo parágrafo e ignora o que foi excluído", () => {
    const file = docx("<w:p><w:r><w:t>Bru</w:t></w:r><w:r><w:t xml:space=\"preserve\">na &amp; cia </w:t></w:r><w:r><w:delText>apagado</w:delText></w:r></w:p><w:p><w:r><w:t>Segunda</w:t></w:r></w:p>");
    expect(extractText(file, "docx")).toBe("Bruna & cia \nSegunda\n");
  });

  it("recusa zip bomb mesmo com tamanho declarado falso, arquivo corrompido e grande demais", () => {
    expect(extractText(zip("word/document.xml", "a".repeat(30 * 1024 * 1024), 10), "docx")).toBeNull();
    expect(extractText(Buffer.from("PK lixo"), "docx")).toBeNull();
    expect(extractText(pdf(`BT (${"a ".repeat(8_000_000)}) Tj ET`), "pdf")).toBeNull();
    expect(extractText(Buffer.alloc(6 * 1024 * 1024), "pdf")).toBeNull();
  });

  it("PDF simples em WinAnsi é lido; o que não dá para garantir vira não lido", () => {
    const content = "BT /F1 12 Tf 10 700 Td (Cota\\347\\343o \\(Natal\\)) Tj 0 -20 Td [(Bru) 20 (na) -300 (Teixeira)] TJ ET";
    expect(extractText(pdf(content), "pdf")?.trim()).toBe("Cotação (Natal)\nBruna Teixeira");
    expect(extractText(pdf(content, "/Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H"), "pdf")).toBeNull();
    expect(extractText(pdf(content, "/Type /Font /Subtype /TrueType /BaseFont /ABC+X"), "pdf")).toBeNull();
    expect(extractText(pdf("q 1 0 0 1 0 0 cm Q"), "pdf")).toBeNull();
    expect(extractText(Buffer.concat([pdf(content), Buffer.from("\n/Encrypt 3 0 R")]), "pdf")).toBeNull();
  });

  it("texto fora de UTF-8 é lido como Windows-1252 e PDF hostil não trava", () => {
    expect(extractText(Buffer.from("João", "latin1"), "text")).toBe("João");
    expect(extractText(Buffer.from("João"), "text")).toBe("João");
    const began = Date.now();
    extractText(pdf("BT 0 -1 Td (ab) Tj ET ".repeat(400_000)), "pdf");
    expect(Date.now() - began).toBeLessThan(5000);
  });

  it("reconhece octet-stream pela extensão, sem aceitar outros tipos", () => {
    expect(documentKind("application/octet-stream", "Pedido.DOCX")).toBe("docx");
    expect(documentKind("image/png", "a.pdf")).toBeNull();
    expect(documentKind("application/msword", "a.doc")).toBeNull();
  });
});

let pg: PGlite, db: ReturnType<typeof pgClient>;
beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); }, 60_000);
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

describe("anexos de e-mail", () => {
  it("lê, completa mensagem antiga, isola falha e a anonimização alcança o texto", async () => {
    let down = true;
    const fetched: string[] = [];
    const f = (async (input: string | URL | Request) => {
      const u = new URL(String(input)), path = u.pathname.replace(/.*\/users\/me/, "");
      if (u.pathname.endsWith("/token")) return reply({ access_token: "a" });
      if (path === "/profile") return reply({ emailAddress: "v@empresa.invalid", historyId: "1" });
      if (path === "/labels") return reply({ labels: [{ id: "L1", name: "Clientes" }] });
      if (path === "/messages") return reply({ messages: [{ id: "m1" }] });
      if (path === "/history") return reply({ historyId: "1" });
      if (path === "/messages/m1/attachments/A1") {
        fetched.push("A1");
        return down ? reply({}, 500) : reply({ data: b64(docx("<w:p><w:r><w:t>Falar com Bruna </w:t></w:r><w:r><w:t>Teixeira</w:t></w:r></w:p>")) });
      }
      return reply({ threadId: "t", labelIds: ["L1"], payload: { mimeType: "multipart/mixed", parts: [
        { mimeType: "text/plain", body: { data: b64("Segue") } },
        { mimeType: DOCX_MIME, filename: "briefing.docx", body: { size: 500, attachmentId: "A1" } },
        { mimeType: "application/pdf", filename: "foto.pdf", body: { size: 5, data: b64("nada") } },
        { mimeType: "image/png", filename: "logo.png", body: { size: 5, attachmentId: "A2" } },
        { mimeType: "text/plain", filename: "gigante.txt", body: { size: 9e6, attachmentId: "A3" } },
      ] } });
    }) as typeof fetch;
    const deps: Deps = { fetch: f, client: { clientId: "id", clientSecret: "s" } };
    const ws = (await seedWorkspace(pg, "anexos")).ws;
    const contact = (await pg.query<{ id: string }>(
      "insert into contacts (workspace_id,name,email,source) values ($1,'Bruna Teixeira','bruna@cliente.invalid','t') returning id", [ws])).rows[0].id;
    const c = await ensureConnector(db, ws, "google_gmail");
    await finishConnector(db, c, { access_token: "a", refresh_token: "r", scope: SERVICES.google_gmail.scopes.join(" ") }, f);
    const conn = (await getConnector(db, ws, c.id)) as Connector;
    await addResource(db, conn, deps, "L1");
    const data = async () => (await pg.query<{ data: { body?: string; attachments: { textStatus: string; text?: string }[] } }>(
      "select data from connector_items where connection_id=$1", [conn.id])).rows[0].data;

    expect((await syncConnector(db, conn, deps)).errors).toEqual([]);
    expect((await data()).body).toBe("Segue");
    expect((await data()).attachments.map((a) => a.textStatus)).toEqual(["error", "unreadable", "unsupported", "too_big"]);
    expect(JSON.stringify(await data())).not.toContain("A1");

    down = false;
    await syncConnector(db, conn, deps);
    expect((await data()).attachments[0]).toMatchObject({ textStatus: "indexed", text: "Falar com Bruna Teixeira" });
    const before = fetched.length;
    await syncConnector(db, conn, deps);
    expect(fetched).toHaveLength(before);

    await anonymizeSubject(db, ws, contact);
    expect(JSON.stringify(await data())).not.toContain("Teixeira");
  });
});
