/** Resposta automática e rascunho de cotação: banco em memória, IA ausente e envio simulado. */
import { describe, expect, it } from "vitest";
import { executeTask } from "@/modules/agents/runtime";
import { agents } from "@/modules/attendance/agent";
import { enqueueReplies } from "@/modules/attendance/jobs";
import { parsePolicy } from "@/modules/attendance/policy";
import { autoReply } from "@/modules/attendance/reply";
import { unitPrice } from "@/modules/attendance/rules";
import { createQuoteDraft, openFromConversation, qualifyLead } from "@/modules/attendance/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const TZ = "America/Sao_Paulo";

async function setup(o: { permission?: string; policy?: boolean; text?: string } = {}) {
  const pg = await freshDb();
  const { ws } = await seedWorkspace(pg, "atd-r");
  const db = pgClient(pg);
  const one = async (sql: string, params: unknown[] = []) => (await pg.query<{ id: string }>(sql, params)).rows[0]?.id;
  let position = 1;
  for (const name of ["Novo", "Cotação"]) {
    await pg.query("insert into funnel_stages (workspace_id,name,kind,position) values ($1,$2,'open',$3) on conflict do nothing", [ws, name, position++]);
  }
  const product = await one("insert into products (workspace_id,slug,name,published) values ($1,'caneca','Caneca',true) returning id", [ws]);
  await pg.query(`insert into product_commercials (workspace_id,product_id,cost_cents,supplier_lead_days,price_tiers)
    values ($1,$2,900,10,$3)`, [ws, product, JSON.stringify([{ min_quantity: 10, unit_price_cents: 2500 }])]);
  if (o.policy !== false) {
    // Horário aberto o dia todo: o teste não pode depender da hora em que roda.
    await pg.query("insert into radar_settings (workspace_id,channels) values ($1,$2)",
      [ws, JSON.stringify({ attendance: { auto_reply: true, billed_by: "Geo", from_hour: 0, to_hour: 24 } })]);
  }
  const contact = await one("insert into contacts (workspace_id,name,phone,source,whatsapp_permission) values ($1,'Maria','5511922220000','whatsapp',$2) returning id",
    [ws, o.permission ?? "transactional"]);
  const at = new Date(Date.now() - 60_000).toISOString();
  const conversation = (await one("insert into conversations (workspace_id,contact_id,phone,last_inbound_at) values ($1,$2,'5511922220000',$3) returning id",
    [ws, contact, at]))!;
  const say = async (body: string, when = new Date().toISOString()) => (await one(
    "insert into messages (workspace_id,conversation_id,direction,status,body,created_at) values ($1,$2,'in','received',$3,$4) returning id",
    [ws, conversation, body, when]))!;
  const message = await say(o.text ?? "Quero 40 canecas.", at);
  const reply = (messageId = message) => autoReply(db, ws, { conversationId: conversation, messageId, timezone: TZ, rules: {} });
  const count = async (sql: string) => Number((await pg.query<{ n: string }>(sql)).rows[0].n);
  const sent = () => count("select count(*) n from messages where direction='out'");
  return { pg, ws, db, conversation, message, say, reply, count, sent };
}

describe("resposta automática", { timeout: 60_000 }, () => {
  it("desligada por padrão", async () => {
    expect(parsePolicy({}).autoReply).toBe(false);
    expect(parsePolicy({ attendance: { auto_reply: "true" } }).autoReply).toBe(false);
    const t = await setup({ policy: false });
    expect(await t.reply()).toMatchObject({ sent: false, reason: "Resposta automática desligada." });
    expect(await t.sent()).toBe(0);
  });

  it("responde em simulação, sem preço, e cria um só rascunho calculado no servidor", async () => {
    const t = await setup();
    const first = await t.reply();
    expect(first).toMatchObject({ sent: true, status: "recorded" });
    expect(await t.reply()).toMatchObject({ quoteId: first.quoteId });
    expect(await t.sent()).toBe(1);
    const out = (await t.pg.query<{ body: string; status_detail: string }>("select body,status_detail from messages where direction='out'")).rows[0];
    expect(out.status_detail).toContain("SIMULADO");
    expect(out.body).toContain("Caneca");
    expect(out.body).not.toMatch(/R\$|25,00|900|dias/);
    expect(await t.count("select count(*) n from quotes")).toBe(1);
    const v = (await t.pg.query<{ items: unknown; total_cents: string; status: string; needs_margin_approval: boolean }>(
      "select items,total_cents,status,needs_margin_approval from quote_versions")).rows[0];
    expect(v).toMatchObject({ status: "draft", needs_margin_approval: true });
    expect(Number(v.total_cents)).toBe(100_000);
    expect(JSON.stringify(v.items)).not.toContain("900");
    expect(await t.count("select count(*) n from quote_version_costs where supply_cents=36000")).toBe(1);
  });

  it("sem consentimento não envia; pessoa na conversa e mensagem antiga também não", async () => {
    const t = await setup({ permission: "unknown" });
    expect((await t.reply()).reason).toContain("permissão");
    expect(await t.sent()).toBe(0);
    const newer = await t.say("E o frete?");
    expect((await t.reply()).reason).toContain("mais nova");
    await t.pg.query("insert into messages (workspace_id,conversation_id,direction,status,body) values ($1,$2,'manual_log','recorded','liguei')",
      [t.ws, t.conversation]);
    expect((await t.reply(newer)).reason).toContain("pessoa");
    expect(await t.sent()).toBe(0);
  });

  it("desconto vai para uma pessoa e o robô para", async () => {
    const t = await setup({ text: "Quero 40 canecas, tem desconto?" });
    expect(await t.reply()).toMatchObject({ sent: false, needsHuman: true });
    expect(await t.sent()).toBe(0);
    expect(await t.count("select count(*) n from quotes")).toBe(0);
    expect(await t.count("select count(*) n from conversations where status='needs_human'")).toBe(1);
    const next = await t.say("alô?");
    expect((await t.reply(next)).reason).toContain("aguardando pessoa");
  });

  it("pela fila do runtime exige autonomia de execução e não duplica tarefa", async () => {
    const t = await setup();
    await t.pg.query("insert into agent_configs (workspace_id,agent,enabled,autonomy) values ($1,'attendance',true,'draft')", [t.ws]);
    await enqueueReplies(t.db);
    expect(await t.count("select count(*) n from agent_tasks")).toBe(0);
    await t.pg.query("update agent_configs set autonomy='execute'");
    await enqueueReplies(t.db);
    await enqueueReplies(t.db);
    expect(await t.count("select count(*) n from agent_tasks where kind='attendance.reply'")).toBe(1);
    const id = (await t.pg.query<{ id: string }>("select id from agent_tasks")).rows[0].id;
    const noKey = () => ({ limit: 0, fetch, used: async () => 0, record: async () => {} });
    expect(await executeTask(t.db, id, { handlers: agents, ai: noKey })).toBe("done");
    expect(await t.sent()).toBe(1);
    expect(await t.count("select count(*) n from quotes")).toBe(1);
  });

  it("rascunhos simultâneos não duplicam e quantidade abaixo da faixa fica sem preço", async () => {
    const t = await setup({ text: "Quero 5 canecas." });
    const opp = await openFromConversation(t.db, t.ws, t.conversation);
    await qualifyLead(t.db, t.ws, opp, { timezone: TZ });
    const draft = () => createQuoteDraft(t.db, t.ws, { opportunityId: opp, billedBy: "Geo", productIds: [], timezone: TZ, rules: {} });
    const [a, b] = await Promise.all([draft(), draft()]);
    expect(a.quoteId).toBe(b.quoteId);
    expect(await t.count("select count(*) n from quote_versions")).toBe(1);
    expect(await t.count("select count(*) n from quote_versions where total_cents=0")).toBe(1);
    expect(unitPrice({ price_tiers: [{ min_quantity: 10, unit_price_cents: 2500 }] } as never, 5)).toBeNull();
  });
});
