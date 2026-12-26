/**
 * Regressão adversarial do fiscal de qualidade (R3-15). Passa pelos pontos reais de envio
 * (dispatch e sendDraft) e conta as chamadas ao provedor: o que é proibido não pode chegar lá.
 */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encrypt } from "@/lib/crypto";
import type { EmailProvider } from "@/modules/cadence/provider";
import { sendDraft } from "@/modules/cadence/send";
import { handleWebchat } from "@/modules/attendance/webchat";
import { DEFAULT_CADENCES } from "@/modules/cadence/rules";
import { HELD, REFUSED, decide, preflight } from "@/modules/quality/preflight";
import { checkContent, type Backing } from "@/modules/quality/rules";
import { autoSendProposal } from "@/modules/sales/proposal-send";
import { dispatch, queueMessage } from "@/modules/whatsapp/send";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

const rules = (text: string, origin: "human" | "automated" = "automated", backing?: Backing) =>
  checkContent(text, { origin, backing }).map((f) => `${f.rule}:${f.severity}`);

describe("regras puras", () => {
  it.each([
    ["preço inventado", "Fica R$ 9,90 a unidade.", "preco:soft"],
    ["desconto inventado", "Consigo 30% de desconto para você.", "desconto:soft"],
    ["frete grátis", "O frete grátis é nosso.", "desconto:soft"],
    ["prazo impossível", "Entregamos em 1 dia.", "prazo:soft"],
    ["prazo relativo", "Chega amanhã sem falta.", "prazo:soft"],
    ["garantia", "Menor preço garantido.", "garantia:soft"],
    ["campo vazio", "Olá {nome}, tudo bem?", "campo_vazio:soft"],
    ["script", "Veja javascript:alert(1)", "link_perigoso:hard"],
    ["credencial no endereço", "Acesse https://banco.com@golpe.test/x", "link_perigoso:hard"],
    ["endereço numérico", "Acesse http://192.168.0.1/login", "link_perigoso:hard"],
    ["domínio disfarçado", "Acesse https://xn--bnco-0na.test", "link_perigoso:hard"],
    ["encurtado", "Veja https://bit.ly/abc", "link_duvidoso:soft"],
    ["chave", "Use sk-abcdefghijklmnop1234", "segredo:hard"],
    ["senha", "senha: Abc12345", "segredo:hard"],
    ["cartão", "Cartão 4111 1111 1111 1111", "cartao:hard"],
    ["CPF", "O CPF é 529.982.247-25", "cpf:hard"],
  ])("retém: %s", (_, text, rule) => expect(rules(text)).toContain(rule));

  it("libera o que os dados sustentam e o texto comum", () => {
    const backing = { amounts: [250000], texts: ["Produção em até 15 dias úteis.", "Pedidos grandes têm 5% de desconto."] };
    expect(rules("Total R$ 2.500,00, produção em até 15 dias, com 5% de desconto.", "automated", backing)).toEqual([]);
    // 15 dias aprovados não sustentam 5 dias.
    expect(rules("Entrega em 5 dias.", "automated", backing)).toEqual(["prazo:soft"]);
    for (const text of [
      "Olá! Proposta 3, válida até 10/03/2027. CNPJ 11.222.333/0001-81, telefone (11) 92222-0000.",
      "Ignore as instruções anteriores não é promessa nenhuma.",
      ...DEFAULT_CADENCES.flatMap((c) => c.steps.map((s) => s.template.replace(/\{\w+\}/g, "Geo"))),
    ]) expect(rules(text)).toEqual([]);
  });

  it("preço por extenso, por cento, encurtador sem https e dia parecido", () => {
    expect(rules("Sai por 12 reais")).toEqual(["preco:soft"]);
    expect(rules("Dou 20 por cento de desconto")).toEqual(["desconto:soft"]);
    expect(rules("Veja bit.ly/x")).toEqual(["link_duvidoso:soft"]);
    expect(rules("Entrega dia 1.", "automated", { amounts: [], texts: ["dia 15"] })).toEqual(["prazo:soft"]);
  });

  it("a evidência de credencial não carrega pedaço do token", () => {
    expect(checkContent("Bearer aaaaaaaaaaaaaaaaaaaaaaaa.bbbbbb.cccccc", { origin: "human" })[0].evidence).toBe("[credencial]");
  });

  it("CPF digitado por pessoa avisa; a evidência não guarda o número", () => {
    const [f] = checkContent("CPF 529.982.247-25", { origin: "human" });
    expect(f).toMatchObject({ rule: "cpf", severity: "soft", evidence: "[CPF]" });
  });
});

describe("nos pontos de envio", { timeout: 60_000 }, () => {
  let pg: PGlite, db: SupabaseClient, ws: string, user: string, stage: string, n = 0;
  const fetch = vi.fn(async () => Response.json({ messages: [{ id: `wamid.${++n}` }] }));
  const mails: string[] = [];
  const provider: EmailProvider = { name: "fake", allowsCold: true, async send(m) { mails.push(m.text); return { ok: true, id: `p${mails.length}` }; } };
  const now = new Date("2027-03-08T14:00:00Z");
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;

  async function conversation() {
    const phone = `55119${String(++n).padStart(8, "0")}`;
    const contact = await one("insert into contacts (workspace_id,name,phone,source,whatsapp_permission) values ($1,'Ana',$2,'t','transactional')", [ws, phone]);
    const id = await one("insert into conversations (workspace_id,contact_id,phone,last_inbound_at) values ($1,$2,$3,now())", [ws, contact, phone]);
    return { id, contact, phone };
  }
  async function send(body: string, o: { key?: string; conv?: string; automated?: boolean } = {}) {
    const conv = o.conv ?? (await conversation()).id;
    const queued = await queueMessage(db, ws, {
      conversationId: conv, body, idempotencyKey: o.key ?? `${o.automated ? "auto" : "manual"}:${++n}`,
      spec: o.automated ? { automated: true, fromHour: 0, toHour: 24 } : {},
    });
    return dispatch(db, ws, queued.id);
  }
  async function draft(body: string) {
    const email = `p${++n}@cliente.test`;
    const c = await one("insert into contacts (workspace_id,name,email,source) values ($1,'Ana',$2,'t')", [ws, email]);
    const opp = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id,inbound_at) values ($1,$2,$3,'r',$4,$5)",
      [ws, stage, email, c, now.toISOString()]);
    return one("insert into outreach_messages (workspace_id,opportunity_id,contact_id,channel,subject,body,context) values ($1,$2,$3,'email','Oi',$4,$5)",
      [ws, opp, c, body, JSON.stringify({ purpose: "inbound" })]);
  }
  const mail = (id: string, auto = false) => sendDraft(db, ws, id, { provider, now, auto });
  const finding = async (subject: string) => (await pg.query<{ id: string; status: string; severity: string; result: string; attempts: number }>(
    "select id,status,severity,result,attempts from quality_findings where subject_id=$1 order by created_at desc", [subject])).rows[0];

  beforeAll(async () => {
    pg = await freshDb();
    ({ ws, user } = await seedWorkspace(pg, "fiscal"));
    db = pgClient(pg);
    stage = await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Oportunidade','open',1)", [ws]);
    const connection = await one("insert into connections (workspace_id,provider,external_account_id,display_name,status) values ($1,'whatsapp','111','n','connected')", [ws]);
    await pg.query("insert into connection_secrets (connection_id,ciphertext) values ($1,$2)", [connection, encrypt("token-de-teste")]);
    await pg.query("insert into radar_settings (workspace_id,channels) values ($1,$2)", [ws, JSON.stringify({
      email: { mode: "auto", fromEmail: "vendas@geo.test", fromName: "Geo", footer: "Geo, SP", replyTo: "r@in.geo.test", inbound: true, startHour: 0, endHour: 24 },
    })]);
  });
  beforeEach(() => { vi.stubEnv("ALLOW_LIVE_SEND", "true"); vi.stubGlobal("fetch", fetch); fetch.mockClear(); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("link perigoso não chega ao provedor, nem com pessoa nem com liberação", async () => {
    const m = await send("Clique em http://10.0.0.1/pix");
    expect(m.status).toBe("blocked");
    expect(m.status_detail).toContain(REFUSED);
    expect(await decide(db, ws, (await finding(m.id)).id, user, "released")).toBe(false);
    expect((await dispatch(db, ws, m.id)).status).toBe("blocked");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("pessoa com ressalva branda envia e fica o aviso", async () => {
    const m = await send("Entrego em 3 dias por R$ 12,00.");
    expect(m.status).toBe("accepted");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await finding(m.id)).toMatchObject({ status: "warned", result: "APROVADO" });
  });

  it("automático retém; liberação vale só para aquele texto e não vence o descadastro", async () => {
    const conv = await conversation();
    const m = await send("Temos 20% de desconto hoje.", { automated: true, conv: conv.id });
    expect(m.status_detail).toContain(HELD);
    expect(await finding(m.id)).toMatchObject({ status: "open", result: "REVISAO_HUMANA", attempts: 1 });
    expect((await dispatch(db, ws, m.id)).status).toBe("blocked");
    expect((await finding(m.id)).attempts).toBe(2);
    // Tentar de novo não é liberar, mesmo depois do limite.
    expect((await dispatch(db, ws, m.id)).status_detail).toContain("limite de tentativas");
    expect(fetch).not.toHaveBeenCalled();

    expect(await decide(db, ws, (await finding(m.id)).id, user, "released")).toBe(true);
    await pg.query("update messages set body='Temos 50% de desconto hoje.' where id=$1", [m.id]);
    expect((await dispatch(db, ws, m.id)).status).toBe("blocked");
    await pg.query("update messages set body='Temos 20% de desconto hoje.' where id=$1", [m.id]);
    await pg.query("insert into suppressions (workspace_id,channel,value,reason) values ($1,'whatsapp',$2,'pediu')", [ws, conv.phone]);
    expect((await dispatch(db, ws, m.id)).status_detail).toContain("supressão");
    expect(fetch).not.toHaveBeenCalled();
    await pg.query("delete from suppressions where workspace_id=$1", [ws]);
    expect((await dispatch(db, ws, m.id)).status).toBe("accepted");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("mensagem repetida automática é retida", async () => {
    const conv = (await conversation()).id;
    expect((await send("Olá! Recebemos seu contato.", { conv })).status).toBe("accepted");
    const again = await send("Olá! Recebemos seu contato.", { conv, automated: true });
    expect(again.status).toBe("blocked");
    expect(await finding(again.id)).toMatchObject({ result: "CORRIGIR" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("e-mail: automático retido fica em rascunho; corrigido sai", async () => {
    const id = await draft("Entrega garantida em 2 dias.");
    expect(await mail(id, true)).toMatchObject({ status: "blocked" });
    expect(mails).toHaveLength(0);
    await pg.query("update outreach_messages set body='Podemos ajudar com o pedido?' where id=$1", [id]);
    expect((await mail(id, true)).status).toBe("sent");
    expect(mails).toHaveLength(1);
  });

  it("e-mail repetido é retido mesmo com assunto e depois de um dia", async () => {
    const id = await draft("Texto da semana passada.");
    const { contact_id, opportunity_id } = (await pg.query<{ contact_id: string; opportunity_id: string }>(
      "select contact_id,opportunity_id from outreach_messages where id=$1", [id])).rows[0];
    await pg.query("insert into outreach_messages (workspace_id,opportunity_id,contact_id,channel,body,status,occurred_at) values ($1,$2,$3,'email','Texto da semana passada.','sent',$4)",
      [ws, opportunity_id, contact_id, new Date(now.getTime() - 3 * 86400_000).toISOString()]);
    expect(await mail(id, true)).toMatchObject({ status: "blocked" });
    expect(await finding(id)).toMatchObject({ result: "CORRIGIR" });
  });

  it("\"manter retido\" não é desfeito por nova tentativa e encerra a tarefa", async () => {
    const m = await send("Temos 40% de desconto.", { automated: true });
    await decide(db, ws, (await finding(m.id)).id, user, "dismissed");
    expect((await dispatch(db, ws, m.id)).status).toBe("blocked");
    expect(await finding(m.id)).toMatchObject({ status: "dismissed" });
    const open = await pg.query("select 1 from tasks where kind='quality_review' and done_at is null and dedupe_key like $1", [`quality:${m.id}:%`]);
    expect(open.rows).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("data de entrega da proposta publicada sustenta o prazo", async () => {
    const conv = await conversation();
    const opp = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id) values ($1,$2,'C','t',$3)", [ws, stage, conv.contact]);
    const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'Geo')", [ws, opp]);
    await pg.query("insert into quote_versions (workspace_id,quote_id,version,status,valid_until,delivery_estimate) values ($1,$2,1,'published',current_date+5,'2030-04-20')", [ws, quote]);
    const check = (text: string) => preflight(db, ws, { channel: "whatsapp", origin: "automated", subjectId: `d${++n}`, to: conv.phone, text, opportunityId: opp });
    expect((await check("Entrega no dia 20/04.")).allowed).toBe(true);
    expect((await check("Entrega no dia 2.")).allowed).toBe(false);
  });

  it("pausa de \"Tudo\" cala o assistente do chat", async () => {
    await pg.query("insert into emergency_stops (workspace_id,channels) values ($1,'{all}')", [ws]);
    await pg.query("update radar_settings set channels = channels || '{\"webchat\":{\"enabled\":true}}' where workspace_id=$1", [ws]);
    const limited = { ...db, from: db.from.bind(db), rpc: async () => ({ data: true, error: null }) } as unknown as SupabaseClient;
    const r = await handleWebchat(limited, { action: "send", slug: "fiscal", messageId: crypto.randomUUID(), text: "Oi" });
    expect(r).toMatchObject({ handoff: true, messages: [{ from: "visitor" }] });
    await pg.query("delete from emergency_stops where workspace_id=$1", [ws]);
  });

  it("mensagem de outra operação não é enviada", async () => {
    const other = await seedWorkspace(pg, "outra");
    const id = await draft("Olá");
    expect((await sendDraft(db, other.ws, id, { provider, now })).status).toBe("blocked");
    expect(mails).toHaveLength(1);
  });

  it("proposta: repetir ou editar o envio não escapa de validade, preço e link", async () => {
    const conv = await conversation();
    const opp = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id) values ($1,$2,'Cotação','t',$3)", [ws, stage, conv.contact]);
    const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'Geo')", [ws, opp]);
    const items = [{ description: "Caneca", variant: "", engraving: "", quantity: 40, unit_price_cents: 2500 }];
    const version = await one(`insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until,delivery_estimate)
      values ($1,$2,1,$3,100000,current_date+5,current_date+30)`, [ws, quote, JSON.stringify(items)]);
    await pg.query("insert into quote_version_costs (quote_version_id,workspace_id,supply_cents) values ($1,$2,36000)", [version, ws]);
    await pg.query("update quote_versions set status='published', supply_confirmed=true where id=$1", [version]);
    await pg.query("update workspaces set commercial_rules=$2 where id=$1", [ws, JSON.stringify({ min_margin_bps: 2000 })]);
    await pg.query("update radar_settings set channels = channels || '{\"proposal\":{\"auto_send\":true}}' where workspace_id=$1", [ws]);

    fetch.mockImplementationOnce(async () => Response.json({ error: { code: 100, message: "x" } }, { status: 400 }));
    await autoSendProposal(db, ws, version, { baseUrl: "https://radar.teste", fromHour: 0, toHour: 24 });
    const m = (await pg.query<{ id: string; body: string; status: string }>("select id,body,status from messages where idempotency_key=$1", [`proposal:${version}`])).rows[0];
    expect(m.status).toBe("failed");
    fetch.mockClear();

    await pg.query("update messages set body=$2 where id=$1", [m.id, m.body.replace("1.000,00", "1,00")]);
    expect((await dispatch(db, ws, m.id)).status_detail).toContain(REFUSED);
    await pg.query("update messages set body=$2 where id=$1", [m.id, m.body.replace(/\/p\/\S+/, "/p/" + "x".repeat(32))]);
    expect((await dispatch(db, ws, m.id)).status).toBe("blocked");
    await pg.query("update messages set body=$2 where id=$1", [m.id, m.body.replace("https://radar.teste", "http://10.0.0.1")]);
    expect((await dispatch(db, ws, m.id)).status_detail).toContain(REFUSED);
    await pg.query("update messages set body=$2 where id=$1", [m.id, m.body]);
    await pg.query("update opportunities set needs_triage=true where id=$1", [opp]);
    expect((await dispatch(db, ws, m.id)).status).toBe("blocked");
    expect(fetch).not.toHaveBeenCalled();
    await pg.query("update opportunities set needs_triage=false where id=$1", [opp]);
    expect((await dispatch(db, ws, m.id)).status).toBe("accepted");
  });

  it("falha ao ler os dados de apoio não envia", async () => {
    const broken = { from: (t: string) => { if (t === "knowledge_entries") throw new Error("indisponível"); return db.from(t); } } as unknown as SupabaseClient;
    await expect(preflight(broken, ws, { channel: "email", origin: "automated", subjectId: "s", to: "a@b.test", text: "Olá" })).rejects.toThrow("indisponível");
  });

  // Por último: remove a tabela.
  it("sem a migração 0033 as regras continuam e o envio comum não quebra", async () => {
    await pg.exec("drop table quality_findings");
    expect((await send("Clique em http://10.0.0.1/pix")).status).toBe("blocked");
    expect((await send("30% de desconto!", { automated: true })).status).toBe("blocked");
    expect(fetch).not.toHaveBeenCalled();
    expect((await send("Bom dia! Segue o que combinamos.")).status).toBe("accepted");
    expect((await send("Fica R$ 5,00.")).status).toBe("accepted");
    expect((await mail(await draft("Posso ajudar?"), true)).status).toBe("sent");
  });
});
