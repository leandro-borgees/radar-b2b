/** Resposta de e-mail no núcleo de conversas e proposta por e-mail. Provedor e leitura simulados. */
import { describe, expect, it } from "vitest";
import { asksOptOut, replyText } from "@/modules/attendance/email";
import { listInbox } from "@/modules/attendance/service";
import { fetchReceived, parseEvent, type EmailProvider, type Mail, type ReceivedMail } from "@/modules/cadence/provider";
import { receiveEvent, sendDraft } from "@/modules/cadence/send";
import { autoSendProposal, pendingProposals } from "@/modules/sales/proposal-send";
import { checkEligibility } from "@/modules/whatsapp/context";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
// Segunda-feira, 11h em São Paulo.
const now = new Date("2027-03-08T14:00:00Z");
const quoted = "\n\nEm seg., 8 de mar., Ageu <vendas@ageu.test> escreveu:\n> Para não receber mais e-mails: https://x/api/public/unsubscribe?t=1";

async function setup(o: { inbound?: boolean; phone?: string | null; emailMode?: string; email?: boolean } = {}) {
  const pg = await freshDb();
  const { ws } = await seedWorkspace(pg, "mail-a");
  const db = pgClient(pg);
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;
  const channels = {
    email: { mode: o.emailMode ?? "auto", fromEmail: "vendas@ageu.test", footer: "Ageu, Barueri/SP", replyTo: "r@in.ageu.test", inbound: true },
    proposal: { auto_send: true, email: o.email ?? true },
  };
  await pg.query("insert into radar_settings (workspace_id,channels) values ($1,$2) on conflict (workspace_id) do update set channels=$2", [ws, JSON.stringify(channels)]);
  await pg.query("update workspaces set commercial_rules=$2 where id=$1", [ws, JSON.stringify({ min_margin_bps: 2000 })]);
  await pg.query("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Novo','open',1) on conflict do nothing", [ws]);
  const [stage] = (await pg.query<{ id: string }>("select id from funnel_stages where workspace_id=$1 and kind='open' order by position limit 1", [ws])).rows;
  const contact = await one("insert into contacts (workspace_id,name,email,phone,source) values ($1,'Maria','maria@cliente.test',$2,'site')", [ws, o.phone ?? null]);
  const opp = await one("insert into opportunities (workspace_id,title,stage_id,contact_id,signal_reason,inbound_at) values ($1,'Cotação',$2,$3,'r',$4)",
    [ws, stage.id, contact, o.inbound === false ? null : now.toISOString()]);
  const rows = async <T = Record<string, unknown>>(sql: string) => (await pg.query<T>(sql)).rows;
  const outbox: Mail[] = [];
  const provider: EmailProvider = { name: "fake", allowsCold: false, async send(m) { outbox.push(m); return { ok: true, id: `p${outbox.length}` }; } };
  return { pg, ws, db, one, rows, contact: contact, opp, outbox, provider };
}

type T = Awaited<ReturnType<typeof setup>>;
async function sentMail(t: T) {
  const id = await t.one("insert into outreach_messages (workspace_id,opportunity_id,contact_id,channel,subject,body,context) values ($1,$2,$3,'email','Oi','Texto',$4)",
    [t.ws, t.opp, t.contact, JSON.stringify({ purpose: "inbound" })]);
  expect(await sendDraft(t.db, t.ws, id, { provider: t.provider, now })).toMatchObject({ status: "sent" });
  return id;
}
const reply = (id: string, emailId: string) => parseEvent({ type: "email.received", data: { email_id: emailId, from: "maria@cliente.test", to: [`r+${id}@in.ageu.test`] } });
const reader = (text: string, subject = "Re: Oi") => async (): Promise<ReceivedMail> => ({ ok: true, from: "Maria <maria@cliente.test>", subject, text });

describe("texto da resposta", () => {
  it("corta a citação, e o rodapé citado não vale como pedido de saída", () => {
    const text = replyText(`Quero 100 canecas.${quoted}`);
    expect(text).toBe("Quero 100 canecas.");
    expect(asksOptOut(text, "Re: Brindes")).toBe(false);
    expect(asksOptOut("Vou parar na empresa às 18h.")).toBe(false);
    for (const s of ["SAIR", "Por favor, não quero mais receber e-mails.", "Me descadastre", "Remova meu e-mail da lista", "Parem de me enviar isso"]) {
      expect(asksOptOut(replyText(`${s}\n\nAtt,\nMaria${quoted}`))).toBe(true);
    }
  });
  it("lê pela API de recebidos, sem HTML, e separa falha passageira de definitiva", async () => {
    let url = "";
    const api = (status: number, body: object) => (async (u: string) => { url = u; return Response.json(body, { status }); }) as unknown as typeof fetch;
    expect(await fetchReceived("k", "abc-1", api(200, { from: "a@b.test", text: null, html: "<p>Oi</p><blockquote>velho</blockquote>" })))
      .toMatchObject({ ok: true, text: expect.stringContaining("Oi") });
    expect(url).toBe("https://api.resend.com/emails/receiving/abc-1");
    expect(await fetchReceived("k", "abc", api(403, {}))).toMatchObject({ ok: false, retry: false });
    expect(await fetchReceived("k", "abc", api(500, {}))).toMatchObject({ ok: false, retry: true });
    expect(await fetchReceived("k", "../x", api(200, {}))).toMatchObject({ ok: false, retry: false });
  });
});

describe("resposta recebida", { timeout: 60_000 }, () => {
  it("entra na conversa uma vez, não abre janela de WhatsApp e a segunda resposta também entra", async () => {
    const t = await setup({ phone: "5511933330000" });
    const id = await sentMail(t);
    // Contato que nós iniciamos (sem marca de entrada): a resposta ainda precisa aparecer na fila.
    await t.pg.query("update opportunities set inbound_at=null where id=$1", [t.opp]);
    await receiveEvent(t.db, "ev1", reply(id, "r1"), now, reader(`Quero 100 canecas.${quoted}`));
    await receiveEvent(t.db, "ev2", reply(id, "r1"), now, reader("repetido"));
    await receiveEvent(t.db, "ev3", reply(id, "r2"), now, reader("Para sexta."));
    const messages = await t.rows<{ body: string; direction: string }>("select body,direction from messages order by body");
    expect(messages.map((m) => m.body)).toEqual(["Para sexta.", "Quero 100 canecas."]);
    const [conv] = await t.rows<{ phone: string; status: string; opportunity_id: string }>("select phone,status,opportunity_id from conversations");
    expect(conv).toMatchObject({ status: "needs_human", opportunity_id: t.opp });
    expect(conv.phone).toMatch(/^mail:[0-9a-f]{64}$/);
    expect((await listInbox(t.db, t.ws, "America/Sao_Paulo", now))[0]).toMatchObject({ channel: "E-mail", needsHuman: true, respondedAt: null });
    expect(await checkEligibility(t.db, t.ws, { contactId: t.contact, template: null, automated: false, marketing: false, now }))
      .toMatchObject({ reason: expect.stringContaining("24h") });
  });

  it("opt-out escrito suprime e descadastra", async () => {
    const t = await setup();
    const id = await sentMail(t);
    await receiveEvent(t.db, "ev1", reply(id, "r1"), now, reader(`Não quero mais receber.${quoted}`));
    expect(await t.rows("select channel,value from suppressions where value='maria@cliente.test'")).not.toEqual([]);
    expect((await t.rows<{ whatsapp_permission: string }>("select whatsapp_permission from contacts"))[0].whatsapp_permission).toBe("opted_out");
    expect((await t.rows<{ context: { unsubscribed_at?: string } }>("select context from outreach_messages"))[0].context.unsubscribed_at).toBeTruthy();
  });

  it("falha passageira de leitura reentrega; definitiva registra sem texto", async () => {
    const t = await setup();
    const id = await sentMail(t);
    const down = async (): Promise<ReceivedMail> => ({ ok: false, retry: true, error: "HTTP 500" });
    await expect(receiveEvent(t.db, "ev1", reply(id, "r1"), now, down)).rejects.toThrow(/reentrega|não lida/);
    // A cadência já parou e a resposta já conta, mesmo sem o texto.
    expect((await t.rows<{ status: string }>("select status from outreach_messages"))[0].status).toBe("replied");
    await receiveEvent(t.db, "ev1", reply(id, "r1"), now, reader("Chegou."));
    await receiveEvent(t.db, "ev2", reply(id, "r2"), now, async () => ({ ok: false, retry: false, error: "HTTP 403" }));
    expect((await t.rows<{ body: string }>("select body from messages")).map((m) => m.body).sort()[0]).toMatch(/texto não disponível|Chegou/);
    expect((await t.rows("select 1 from messages")).length).toBe(2);
  });
});

async function proposal(t: T) {
  const quote = await t.one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'Geo')", [t.ws, t.opp]);
  const items = [{ description: "Caneca", variant: "", engraving: "", quantity: 40, unit_price_cents: 2500 }];
  const version = await t.one(`insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until,delivery_estimate)
    values ($1,$2,1,$3,100000,'2027-03-20','2027-04-20')`, [t.ws, quote, JSON.stringify(items)]);
  await t.pg.query("insert into quote_version_costs (quote_version_id,workspace_id,supply_cents) values ($1,$2,36000)", [version, t.ws]);
  await t.pg.query("update quote_versions set status='published', supply_confirmed=true where id=$1", [version]);
  return { version, send: (p: EmailProvider | null = t.provider) => autoSendProposal(t.db, t.ws, version, { baseUrl: "https://radar.teste", now, emailProvider: p }) };
}

describe("proposta por e-mail", { timeout: 60_000 }, () => {
  it("sai uma vez, com link e descadastro, e a resposta volta para a conversa", async () => {
    const t = await setup();
    const p = await proposal(t);
    expect(await p.send()).toMatchObject({ sent: true, status: "sent" });
    expect(await p.send()).toMatchObject({ sent: false });
    expect(t.outbox).toHaveLength(1);
    expect(t.outbox[0].text).toMatch(/radar\.teste\/p\/[A-Za-z0-9_-]{32}/);
    expect(t.outbox[0].text).toContain("unsubscribe");
    expect((await t.rows("select 1 from proposal_links")).length).toBe(1);
    expect(await pendingProposals(t.db, t.ws, now)).toEqual([]);
    const [m] = await t.rows<{ id: string }>("select id from outreach_messages");
    await receiveEvent(t.db, "ev1", reply(m.id, "r1"), now, reader("Pode seguir."));
    expect((await t.rows("select 1 from messages where direction='in'")).length).toBe(1);
  });

  it.each([
    ["sem relação prévia", { inbound: false }, /relação prévia/],
    ["política de e-mail desligada", { email: false }, /sem telefone/],
    ["e-mail fora do modo automático", { emailMode: "manual" }, /desligado/],
  ])("não sai: %s", async (_, options, reason) => {
    const t = await setup(options);
    const r = await (await proposal(t)).send();
    expect(r).toMatchObject({ sent: false, reason: expect.stringMatching(reason) });
    expect(t.outbox).toHaveLength(0);
    expect((await t.rows("select 1 from proposal_links")).length).toBe(0);
  });

  it("simulação não conta como envio nem como feita", async () => {
    const t = await setup();
    const p = await proposal(t);
    expect(await p.send(null)).toMatchObject({ sent: true, status: "simulated" });
    expect((await t.rows<{ status: string }>("select status from outreach_messages"))[0].status).toBe("draft");
    expect(await pendingProposals(t.db, t.ws, now)).toEqual([p.version]);
  });
});
