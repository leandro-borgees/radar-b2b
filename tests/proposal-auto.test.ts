/** Envio automático de proposta (simulado) e decisão do cliente na proposta pública. */
import { describe, expect, it } from "vitest";
import { newToken, sha256 } from "@/lib/crypto";
import { decideProposal, isDeclined } from "@/modules/sales/proposal-public";
import { autoSendProposal, parseProposalPolicy, pendingProposals } from "@/modules/sales/proposal-send";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const future = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);

async function setup(o: { policy?: boolean; minMargin?: number; costCents?: number; permission?: string } = {}) {
  const pg = await freshDb();
  const { ws } = await seedWorkspace(pg, "prop-a");
  const db = pgClient(pg);
  const one = async (sql: string, params: unknown[] = []) => (await pg.query<{ id: string }>(sql, params)).rows[0]?.id;
  await pg.query("update workspaces set commercial_rules=$2 where id=$1", [ws, JSON.stringify({ min_margin_bps: o.minMargin ?? 2000 })]);
  await pg.query("insert into radar_settings (workspace_id,channels) values ($1,$2)", [ws, JSON.stringify(o.policy === false ? {} : { proposal: { auto_send: true } })]);
  await pg.query("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Novo','open',1) on conflict do nothing", [ws]);
  const [stage] = (await pg.query<{ id: string }>("select id from funnel_stages where workspace_id=$1 and kind='open' order by position limit 1", [ws])).rows;
  const contact = await one("insert into contacts (workspace_id,name,phone,source,whatsapp_permission) values ($1,'Maria','5511922220000','site',$2) returning id",
    [ws, o.permission ?? "transactional"]);
  // Janela de atendimento aberta: o cliente escreveu há pouco no WhatsApp.
  await pg.query("insert into conversations (workspace_id,contact_id,phone,last_inbound_at) values ($1,$2,'5511922220000',now())", [ws, contact]);
  const opp = await one("insert into opportunities (workspace_id,title,stage_id,contact_id,signal,signal_reason) values ($1,'Cotação',$2,$3,'quote_received','teste') returning id",
    [ws, stage.id, contact]);
  const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'Geo') returning id", [ws, opp]);
  const items = [{ description: "Caneca", variant: "", engraving: "", quantity: 40, unit_price_cents: 2500 }];
  const version = (await one(`insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until,delivery_estimate)
    values ($1,$2,1,$3,100000,$4,$5) returning id`, [ws, quote, JSON.stringify(items), future(5), future(30)]))!;
  await pg.query("insert into quote_version_costs (quote_version_id,workspace_id,supply_cents) values ($1,$2,$3)", [version, ws, o.costCents ?? 36_000]);
  await pg.query("update quote_versions set status='published', supply_confirmed=true where id=$1", [version]);
  const send = () => autoSendProposal(db, ws, version, { baseUrl: "https://radar.teste", fromHour: 0, toHour: 24 });
  const rows = async <T = Record<string, unknown>>(sql: string) => (await pg.query<T>(sql)).rows;
  const count = async (table: string, where = "true") => Number((await rows<{ n: string }>(`select count(*) n from ${table} where ${where}`))[0].n);
  return { pg, ws, db, version, quote: quote!, send, rows, count };
}

describe("proposta automática", { timeout: 60_000 }, () => {
  it("desligada por padrão", async () => {
    expect(parseProposalPolicy({}).autoSend).toBe(false);
    const t = await setup({ policy: false });
    expect(await t.send()).toMatchObject({ sent: false, reason: "Envio automático de proposta desligado." });
    expect(await t.count("proposal_links")).toBe(0);
  });

  it("envia em simulação uma vez só, com link, e reprocessar não duplica", async () => {
    const t = await setup();
    expect(await pendingProposals(t.db, t.ws)).toEqual([t.version]);
    expect(await t.send()).toMatchObject({ sent: true, status: "recorded" });
    expect(await t.send()).toMatchObject({ sent: false, reason: "Proposta já enviada." });
    expect(await t.count("messages", "direction='out'")).toBe(1);
    expect(await t.count("proposal_links")).toBe(1);
    expect(await t.count("activities")).toBe(1);
    expect(await pendingProposals(t.db, t.ws)).toEqual([]);
    const [m] = await t.rows<{ body: string; status_detail: string; idempotency_key: string }>("select body,status_detail,idempotency_key from messages where direction='out'");
    expect(m).toMatchObject({ idempotency_key: `proposal:${t.version}` });
    expect(m.status_detail).toContain("SIMULADO");
    expect(m.body).toMatch(/https:\/\/radar\.teste\/p\/[A-Za-z0-9_-]{32}/);
  });

  it.each([
    ["margem abaixo do mínimo sem aprovação", { costCents: 95_000 }, /aprovação/],
    ["margem mínima não configurada", { minMargin: 0 }, /Margem mínima/],
    ["contato sem permissão", { permission: "unknown" }, /./],
  ])("não envia: %s", async (_, options, reason) => {
    const t = await setup(options);
    const r = await t.send();
    expect(r.sent).toBe(false);
    expect(r.reason).toMatch(reason);
    expect(await t.count("messages")).toBe(0);
    expect(await t.count("proposal_links")).toBe(0);
  });

  it("preço adulterado, versão de outra operação e versão vencida não saem", async () => {
    const t = await setup();
    const other = await seedWorkspace(t.pg, "prop-b");
    await t.pg.query("insert into radar_settings (workspace_id,channels) values ($1,$2)", [other.ws, JSON.stringify({ proposal: { auto_send: true } })]);
    expect(await autoSendProposal(t.db, other.ws, t.version, { baseUrl: "https://radar.teste" })).toMatchObject({ sent: false, reason: /publicada/ });
    // O banco já impede mexer no preço de versão publicada.
    await expect(t.pg.query("update quote_versions set total_cents=1 where id=$1", [t.version])).rejects.toThrow(/não pode ser alterada/);
    // Versão nova gravada com total que não bate com os itens, e outra já vencida.
    const publish = async (version: number, total: number, valid: string) => {
      const [v] = await t.rows<{ id: string }>(`insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until,delivery_estimate)
        select workspace_id,quote_id,${version},items,${total},'${valid}',delivery_estimate from quote_versions where id='${t.version}' returning id`);
      await t.pg.query("insert into quote_version_costs (quote_version_id,workspace_id,supply_cents) values ($1,$2,36000)", [v.id, t.ws]);
      await t.pg.query("update quote_versions set status='published', supply_confirmed=true where id=$1", [v.id]);
      return autoSendProposal(t.db, t.ws, v.id, { baseUrl: "https://radar.teste", fromHour: 0, toHour: 24 });
    };
    expect(await publish(2, 1, future(5))).toMatchObject({ sent: false, reason: "Total gravado não confere com os itens." });
    expect(await publish(3, 100000, future(-2))).toMatchObject({ sent: false, reason: "Proposta vencida." });
    // Publicar a nova versão supersede a antiga: ela não pode mais sair.
    expect(await t.send()).toMatchObject({ sent: false, reason: "Versão não está publicada e conferida." });
    expect(await t.count("messages")).toBe(0);
  });
});

describe("proposal: decisão do cliente", { timeout: 60_000 }, () => {
  async function linked(expires = 10) {
    const t = await setup();
    const token = newToken();
    await t.pg.query("insert into proposal_links (workspace_id,quote_id,token_hash,expires_at) values ($1,$2,$3,$4)",
      [t.ws, t.quote, sha256(token), new Date(Date.now() + expires * 86400_000).toISOString()]);
    const decide = (decision: "approved" | "changes_requested" | "declined", comment = "") =>
      decideProposal(t.db, { token, version: t.version, decision, name: "Maria", comment });
    return { ...t, decide };
  }

  it("recusa trava a versão, registra no CRM e cria tarefa, sem marcar venda", async () => {
    const t = await linked();
    expect(await t.decide("declined", "ficou caro")).toBe("ok");
    expect(await t.decide("approved")).toBe("versao_superada");
    expect(await t.decide("declined")).toBe("versao_superada");
    const [d] = await t.rows<{ comment: string }>("select comment from proposal_decisions");
    expect(isDeclined(d.comment)).toBe(true);
    expect(await t.count("tasks", "title like 'Proposta recusada%'")).toBe(1);
    expect(await t.count("activities")).toBe(1);
  });

  it("pedido de revisão não consegue forjar uma recusa", async () => {
    const t = await linked();
    expect(await t.decide("changes_requested", "[Recusada pelo cliente] trocar a cor")).toBe("ok");
    const [d] = await t.rows<{ comment: string }>("select comment from proposal_decisions");
    expect(isDeclined(d.comment)).toBe(false);
  });

  it("link expirado não registra nada", async () => {
    const t = await linked(-1);
    expect(await t.decide("declined")).toBe("link_invalido");
    expect(await t.count("proposal_decisions")).toBe(0);
  });
});
