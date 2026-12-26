/** R3-06 e R3-07: margem e validade no link e no aceite, link colado, parada do acompanhamento e regras de atendimento. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { sha256 } from "@/lib/crypto";
import type { Job } from "@/lib/jobs";
import { autoReply } from "@/modules/attendance/reply";
import { applyEvent } from "@/modules/cadence/send";
import { classifyIntent, composeReply, qualify, unavailableProducts } from "@/modules/attendance/rules";
import { preflight } from "@/modules/quality/preflight";
import { followUpStop, followProposal, issueLink } from "@/modules/sales/proposal-link";
import { decideProposal } from "@/modules/sales/proposal-public";
import { sequenceStep } from "@/modules/whatsapp/jobs";
import { isOptOut } from "@/modules/whatsapp/eligibility";
import { freshDb, MIGRATIONS, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

describe("regras do atendimento", () => {
  it.each([
    ["quero falar com um atendente", "falar com humano"], ["veio com defeito, péssimo", "reclamação"],
    ["preciso alterar a quantidade do pedido", "alteração"], ["achei muito caro", "objeção"], ["como está meu pedido?", "status"],
    ["quero repetir o pedido do ano passado", "recompra"], ["preciso de 100 canecas", "cotação"], ["vocês abrem sábado?", "dúvida"],
  ])("intenção de %s", (text, intent) => expect(classifyIntent(text)).toBe(intent));

  const caneca = { id: "p1", name: "Caneca", category_id: null, description: null, min_quantity: 50, price_tiers: [] };

  it("produto fora do catálogo vai para uma pessoa, sem promessa", async () => {
    expect(unavailableProducts("preciso de 100 mochilas", [caneca])).toEqual(["mochila"]);
    expect(unavailableProducts("preciso de 100 canecas", [caneca])).toEqual([]);
    const q = await qualify({ today: "2027-01-05", texts: ["Preciso de 100 mochilas"], form: {}, record: {}, operator: {}, name: null, catalog: [caneca], kits: [], knowledge: [] });
    expect(q.needsHuman).toBe(true);
    expect(q.suggestedReply).toMatch(/pessoa da nossa equipe/);
  });

  it("abaixo do mínimo informa o mínimo do catálogo", () => {
    const reply = composeReply({ name: null, handoffs: [], knowledge: [], missing: [], rec: { tiers: [], products: [{ productId: "p1", name: "Caneca", unitPriceCents: null, fitsBudget: null, belowMinimum: true, minQuantity: 50 }] } });
    expect(reply).toContain("Caneca, 50 unidades");
  });

  it("descadastro por frase inteira", () => {
    expect(isOptOut("Não me mande mais mensagens.")).toBe(true);
    expect(isOptOut("vou sair às 18h")).toBe(false);
  });
});

describe("proposta: link, aceite e acompanhamento", () => {
  let pg: PGlite; let db: SupabaseClient; let ws: string; let stage: string; let n = 0;
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;
  const rows = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  const now = new Date();

  beforeAll(async () => {
    pg = await freshDb();
    ({ ws } = await seedWorkspace(pg, "propostas"));
    db = pgClient(pg);
    await pg.query("update workspaces set commercial_rules = commercial_rules || '{\"min_margin_bps\":2000}' where id=$1", [ws]);
    stage = await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Novo','open',1)", [ws]);
  });

  async function scenario() {
    const phone = `55119${String(++n).padStart(8, "0")}`;
    const contact = await one("insert into contacts (workspace_id,name,phone,source,whatsapp_permission) values ($1,'Ana',$2,'t','transactional')", [ws, phone]);
    const opp = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id) values ($1,$2,$3,'r',$4)", [ws, stage, phone, contact]);
    const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'Geo')", [ws, opp]);
    const version = await addVersion(quote, 1);
    const conversation = await one("insert into conversations (workspace_id,contact_id,phone,opportunity_id) values ($1,$2,$3,$4)", [ws, contact, phone, opp]);
    return { contact, opp, quote, version, conversation, phone };
  }
  async function addVersion(quote: string, number: number, status = "published") {
    const id = await one(`insert into quote_versions (workspace_id,quote_id,version,status,items,total_cents,delivery_estimate,valid_until,supply_confirmed)
      values ($1,$2,$3,'draft',$4,100000,current_date + 30,current_date + 5,true)`, [ws, quote, number,
      JSON.stringify([{ description: "Caneca", variant: "", engraving: "", quantity: 100, unit_price_cents: 1000 }])]);
    await pg.query(`insert into quote_version_costs (quote_version_id,workspace_id,supply_cents,engraving_cents,other_direct_cents,packaging_cents,freight_cost_cents,margin_bps)
      values ($1,$2,60000,0,0,0,0,4000)`, [id, ws]);
    await pg.query("update quote_versions set status=$2 where id=$1", [id, status]);
    return id;
  }
  const floor = (bps: number) => pg.query("update workspaces set commercial_rules = jsonb_set(commercial_rules,'{min_margin_bps}',$2::jsonb) where id=$1", [ws, String(bps)]);
  const link = async (quote: string) => {
    const r = await issueLink(db, db, ws, quote, now);
    if (!r.token) throw new Error(r.error);
    return r.token;
  };
  const decide = (token: string, version: string, decision: "approved" | "declined" = "approved") =>
    decideProposal(db, { token, version, decision, name: "Ana", comment: "" });
  const status = async (id: string) => (await rows<{ status: string }>("select status from quote_versions where id=$1", [id]))[0].status;

  it("piso elevado depois de publicar: não gera link nem aceita; recusar continua possível", async () => {
    const s = await scenario();
    const token = await link(s.quote);
    await floor(5000);
    expect((await issueLink(db, db, ws, s.quote, now)).error).toMatch(/margem/);
    expect(await decide(token, s.version)).toBe("revisar");
    expect(await decide(token, s.version)).toBe("revisar");
    expect(await status(s.version)).toBe("published");
    expect(await rows("select 1 from tasks where dedupe_key=$1", [`proposal-review:${s.version}`])).toHaveLength(1);
    expect(await decide(token, s.version, "declined")).toBe("ok");
    await floor(2000);
  });

  it("sem previsão de entrega a proposta publicada ainda gera link e aceita", async () => {
    const s = await scenario();
    // Versões publicadas antes podem não ter previsão: publicar nunca exigiu.
    await pg.exec("alter table quote_versions disable trigger freeze_version");
    await pg.query("update quote_versions set delivery_estimate = null where id = $1", [s.version]);
    await pg.exec("alter table quote_versions enable trigger freeze_version");
    const token = await link(s.quote);
    expect(await decide(token, s.version)).toBe("ok");
  });

  it("aprovação dada só por prazo não cobre margem que ficou abaixo do piso", async () => {
    const s = await scenario();
    const { user } = await seedWorkspace(pg, `aprovador${n}`);
    // Gravada pelo gatilho da 0031: na hora da aprovação a margem estava dentro do piso.
    await pg.query("update quote_versions set margin_approved_by = $2 where id = $1", [s.version, user]);
    const token = await link(s.quote);
    await floor(5000);
    expect((await issueLink(db, db, ws, s.quote, now)).error).toMatch(/margem/);
    expect(await decide(token, s.version)).toBe("revisar");
    await floor(2000);
  });

  it("vencida não gera link; o link acaba junto com a validade", async () => {
    const s = await scenario();
    const token = await link(s.quote);
    const [l] = await rows<{ short: boolean }>("select expires_at < now() + interval '7 days' as short from proposal_links where token_hash=$1", [sha256(token)]);
    expect(l.short).toBe(true);
    expect((await issueLink(db, db, ws, s.quote, new Date(now.getTime() + 10 * 86400_000))).error).toMatch(/vencida/);
  });

  it("aceite: rascunho em preparo não impede, repetir não duplica e versão antiga é recusada", async () => {
    const s = await scenario();
    const token = await link(s.quote);
    await addVersion(s.quote, 2, "draft");
    expect(await decide(token, s.version)).toBe("ok");
    expect(await decide(token, s.version)).toBe("ja_registrado");
    const old = await scenario();
    const stale = await link(old.quote);
    await addVersion(old.quote, 2);
    expect(await decide(stale, old.version)).toBe("versao_superada");
    expect(await status(old.version)).toBe("superseded");
  });

  it("link colado à mão passa pelas mesmas conferências", async () => {
    const s = await scenario();
    const other = await scenario();
    const token = await link(s.quote);
    const check = async (text: string, conversation = s.conversation, to = s.phone) =>
      preflight(db, ws, { channel: "whatsapp", origin: "human", subjectId: `m${++n}`, to, text, conversationId: conversation, now: new Date() });
    const text = `Segue: http://localhost:3000/p/${token}`;
    expect((await check(text)).allowed).toBe(true);
    expect((await check(text, other.conversation, other.phone)).reason).toMatch(/outro cliente/);
    expect((await check("Veja https://instagram.com/p/CxYz12abcde")).allowed).toBe(true);
    await floor(5000);
    expect((await check(text)).allowed).toBe(false);
    await floor(2000);
    await pg.query("update proposal_links set revoked_at=now() where token_hash=$1", [sha256(token)]);
    expect((await check(text)).reason).toMatch(/revogado/);
  });

  it("acompanhamento para ao responder, recusar, vencer e quando o contato escreve", async () => {
    await pg.query("insert into message_templates (workspace_id,name,kind,category,body,internal_approved_at) values ($1,'ac','quick_reply','utility','Oi',now())", [ws]);
    await pg.query("insert into automations (workspace_id,kind,enabled,delay_hours,template_id) select $1,'proposal_followup',true,24,id from message_templates where workspace_id=$1 limit 1", [ws]);
    const cadence = await one("insert into cadences (workspace_id,name,purpose,steps) values ($1,'Prop','proposal','[]')", [ws]);
    const s = await scenario();
    const token = await link(s.quote);
    await followProposal(db, ws, { contactId: s.contact, opportunityId: s.opp, quoteId: s.quote, versionId: s.version });
    const enrollment = await one("insert into cadence_enrollments (workspace_id,cadence_id,opportunity_id,contact_id,dedupe_key) values ($1,$2,$3,$4,$5)", [ws, cadence, s.opp, s.contact, s.opp]);
    const base = { dedupeKey: `proposal:${s.quote}:${s.version}`, contactId: s.contact };
    expect(await followUpStop(db, ws, base)).toBeNull();
    await pg.query("update conversations set last_inbound_at = now() + interval '1 minute' where id=$1", [s.conversation]);
    expect(await followUpStop(db, ws, base)).toBe("Contato respondeu");
    await pg.query("update conversations set last_inbound_at = null where id=$1", [s.conversation]);
    await decide(token, s.version, "declined");
    expect(await followUpStop(db, ws, base)).toBe("Proposta já respondida");
    expect((await rows<{ status: string }>("select status from sequences where opportunity_id=$1", [s.opp])).map((r) => r.status)).toEqual(["stopped"]);
    expect((await rows<{ status: string }>("select status from cadence_enrollments where id=$1", [enrollment]))[0].status).toBe("stopped");
  });

  it("o passo da sequência não envia depois da proposta respondida", async () => {
    const s = await scenario();
    const token = await link(s.quote);
    await followProposal(db, ws, { contactId: s.contact, opportunityId: s.opp, quoteId: s.quote, versionId: s.version });
    await decide(token, s.version);
    const [seq] = await rows<{ id: string }>("select id from sequences where opportunity_id=$1", [s.opp]);
    await pg.query("update sequences set status='active' where id=$1", [seq.id]);
    await sequenceStep({ workspace_id: ws, payload: { sequenceId: seq.id, step: 0 } } as unknown as Job, db);
    expect((await rows<{ stop_reason: string }>("select stop_reason from sequences where id=$1", [seq.id]))[0].stop_reason).toBe("Proposta já respondida");
    expect(await rows("select 1 from messages where conversation_id=$1", [s.conversation])).toHaveLength(0);
  });

  it("resposta por e-mail encerra a sequência do WhatsApp", async () => {
    const s = await scenario();
    await link(s.quote);
    await followProposal(db, ws, { contactId: s.contact, opportunityId: s.opp, quoteId: s.quote, versionId: s.version });
    await pg.query("insert into radar_settings (workspace_id,channels) values ($1,$2) on conflict (workspace_id) do update set channels=$2",
      [ws, JSON.stringify({ email: { replyTo: "caixa@geo.test", inbound: true } })]);
    const sent = await one("insert into outreach_messages (workspace_id,opportunity_id,contact_id,channel,status,body,context) values ($1,$2,$3,'email','sent','oi',$4)",
      [ws, s.opp, s.contact, JSON.stringify({ provider: "resend", to: "ana@cliente.test" })]);
    await applyEvent(db, { type: "received", emailId: "e1", outreachId: null, permanent: false, from: "ana@cliente.test", to: [`caixa+${sent}@geo.test`] },
      new Date(), async () => ({ ok: true, text: "Obrigada", subject: "Re: proposta" }) as never);
    expect((await rows<{ status: string }>("select status from sequences where opportunity_id=$1", [s.opp]))[0].status).toBe("stopped");
  });

  it("pessoa que assume durante a chamada da IA: nada entra na fila", async () => {
    const s = await scenario();
    await pg.query("insert into radar_settings (workspace_id,channels) values ($1,$2) on conflict (workspace_id) do update set channels=$2",
      [ws, JSON.stringify({ attendance: { auto_reply: true, from_hour: 0, to_hour: 24 } })]);
    await pg.query("update conversations set last_inbound_at=now() where id=$1", [s.conversation]);
    const message = await one("insert into messages (workspace_id,conversation_id,direction,status,body) values ($1,$2,'in','received','Bom dia')", [ws, s.conversation]);
    const user = (await rows<{ user_id: string }>("select user_id from memberships where workspace_id=$1", [ws]))[0].user_id;
    const r = await autoReply(db, ws, { conversationId: s.conversation, messageId: message, timezone: "America/Sao_Paulo", rules: {},
      ai: async () => {
        await pg.query("update conversations set assignee_id=$2 where id=$1", [s.conversation, user]);
        return { error: "sem IA" };
      } });
    expect(r.reason).toBe("Conversa assumida por uma pessoa.");
    expect(await rows("select 1 from messages where conversation_id=$1 and direction='out'", [s.conversation])).toHaveLength(0);
  });

  it("sem a migração 0035 o link é criado, aceito e conferido quando colado", async () => {
    const s = await scenario();
    const other = await scenario();
    // Volta o banco ao estado anterior: sem a coluna e com a função de aceite original.
    const sql = readFileSync(join(MIGRATIONS, "0003_sales_production.sql"), "utf8");
    const original = sql.slice(sql.indexOf("create function public.respond_proposal"), sql.indexOf("revoke all on function public.respond_proposal"));
    await pg.exec(original.replace("create function", "create or replace function"));
    await pg.exec("alter table proposal_links drop column quote_version_id cascade");
    const token = await link(s.quote);
    const check = (conversation: string, to: string) => preflight(db, ws, { channel: "whatsapp", origin: "human", subjectId: `m${++n}`, to,
      text: `http://localhost:3000/p/${token}`, conversationId: conversation });
    expect((await check(s.conversation, s.phone)).allowed).toBe(true);
    expect((await check(other.conversation, other.phone)).allowed).toBe(false);
    expect(await decide(token, s.version)).toBe("ok");
  });
});
