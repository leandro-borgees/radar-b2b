/** R3-07: aceite e recusa no CRM, acompanhamento por e-mail e versão publicada congelada. */
import { deflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { newToken, sha256 } from "@/lib/crypto";
import { renderPdf } from "@/modules/materials/pdf";
import { applyEvent, sendDraft } from "@/modules/cadence/send";
import { advanceDue, ensureDefaultCadences, enroll, optOut } from "@/modules/cadence/service";
import { startEmailFollowUp } from "@/modules/sales/proposal-followup";
import { pdfImage } from "@/modules/sales/pdf-image";
import { followProposal } from "@/modules/sales/proposal-link";
import { copyExternalLogo } from "@/modules/sales/proposal-logo";
import { decideProposal } from "@/modules/sales/proposal-public";
import { loadProposal, proposalFile } from "@/modules/sales/proposal-view";
import { isBusinessDay } from "@/modules/scoring/sla";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), supabaseUrl: () => "https://banco.invalid" }));

const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
// Primeiro dia útil a partir de agora (sem feriado fixo nem Sexta Santa): evita que o e-mail do
// teste caia, por acaso do dia em que a suíte roda, num feriado (isBusinessDay bloquearia o envio).
// workDays=todos porque é isso que o teste configura em radar_settings.sla mais abaixo.
const NOW = (() => {
  let d = new Date();
  while (!isBusinessDay(d.toISOString().slice(0, 10), { startHour: 0, endHour: 24, workDays: [0, 1, 2, 3, 4, 5, 6], holidays: [], minutes: 0 })) {
    d = new Date(d.getTime() + 86400_000);
  }
  return d;
})();

function chunk(name: string, body: Buffer) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return Buffer.concat([size, Buffer.from(name, "latin1"), body, Buffer.alloc(4)]);
}
/** PNG 2×2 com transparência. */
function png() {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(2, 0); head.writeUInt32BE(2, 4); head[8] = 8; head[9] = 6;
  const rows = Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 0, 255, 255, 9, 9, 9, 0]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 4, 0, 6, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);

async function setup() {
  const pg = await freshDb();
  const { ws } = await seedWorkspace(pg, "r307");
  const db = pgClient(pg);
  const one = async (sql: string, params: unknown[] = []) => (await pg.query<{ id: string }>(sql, params)).rows[0]?.id;
  const rows = async <T = Record<string, string>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
  await pg.query("update workspaces set commercial_rules=$2, brand=$3 where id=$1",
    [ws, JSON.stringify({ min_margin_bps: 1000, fee_bps: 777 }), JSON.stringify({ name: "Marca", logo_path: `${ws}/brand/logo/a.png`, tax_note: "Impostos inclusos" })]);
  const product = await one("insert into products (workspace_id,slug,name,code,photos) values ($1,'c','Caneca','CN-1',$2) returning id",
    [ws, [`${ws}/p/a.jpg`]]);
  await pg.query("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Proposta enviada','open',5), ($1,'Negociação','open',6), ($1,'Qualificada','open',3) on conflict do nothing", [ws]);
  const stage = await one("select id from funnel_stages where workspace_id=$1 and name='Proposta enviada'", [ws]);
  const contact = await one("insert into contacts (workspace_id,name,email,source) values ($1,'Maria','maria@cliente.test','site') returning id", [ws]);
  const opp = await one("insert into opportunities (workspace_id,title,stage_id,contact_id,signal,signal_reason) values ($1,'o',$2,$3,'quote_received','t') returning id",
    [ws, stage, contact]);
  const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'Geo') returning id", [ws, opp]);
  const items = JSON.stringify([{ description: "Caneca", variant: "", engraving: "", quantity: 40, unit_price_cents: 2500, product_id: product }]);
  const publish = async (n: number) => {
    const id = await one("insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until,delivery_estimate) values ($1,$2,$3,$4,100000,$5,$6) returning id",
      [ws, quote, n, items, day(20), day(30)]);
    await pg.query("insert into quote_version_costs (quote_version_id,workspace_id,supply_cents) values ($1,$2,7777)", [id, ws]);
    await pg.query("update quote_versions set status='published', supply_confirmed=true where id=$1", [id]);
    return id;
  };
  const version = await publish(1);
  const link = async (v = version) => {
    const token = newToken();
    await pg.query("insert into proposal_links (workspace_id,quote_id,quote_version_id,token_hash,expires_at) values ($1,$2,$3,$4,'2099-01-01')",
      [ws, quote, v, sha256(token)]);
    return token;
  };
  const decide = (token: string, decision: "approved" | "declined", v = version) =>
    decideProposal(db, { token, version: v, decision, name: "Maria", comment: "" });
  const enrollments = () => rows("select dedupe_key,status,stop_reason from cadence_enrollments where workspace_id=$1 order by started_at, dedupe_key", [ws]);
  return { pg, ws, db, one, rows, opp, contact, quote, version, publish, link, decide, enrollments };
}

/** Proposta que saiu por e-mail (provedor falso). */
async function mail(t: Awaited<ReturnType<typeof setup>>, version = t.version, simulated = false, now = NOW) {
  await t.pg.query("insert into radar_settings (workspace_id,channels) values ($1,$2) on conflict (workspace_id) do update set channels=excluded.channels", [t.ws,
    JSON.stringify({ email: { mode: "auto", fromEmail: "v@marca.test", footer: "Marca", startHour: 0, endHour: 24 }, sla: { startHour: 0, endHour: 24, workDays: [0, 1, 2, 3, 4, 5, 6] } })]);
  const token = await t.link(version);
  const id = await t.one(`insert into outreach_messages (workspace_id,opportunity_id,contact_id,channel,status,subject,body,context,idempotency_key)
    values ($1,$2,$3,'email','draft','Proposta',$6,$4,$5) returning id`,
    [t.ws, t.opp, t.contact, JSON.stringify({ purpose: "proposal", quote_version_id: version }), `proposal:${version}`,
      `Segue a proposta: total R$ 1.000,00\nhttps://radar.teste/p/${token}`]);
  const provider = simulated ? null : { name: "fake", allowsCold: true, send: async () => ({ ok: true as const, id: "x" }) };
  return sendDraft(t.db, t.ws, id, { provider, now });
}

describe("aceite e recusa", { timeout: 60_000 }, () => {
  it("aceite move para Negociação e cria uma só tarefa, mesmo repetido ou refeito após falha", async () => {
    const t = await setup();
    const token = await t.link();
    expect(await t.decide(token, "approved")).toBe("ok");
    await t.pg.query("delete from tasks where opportunity_id=$1", [t.opp]);
    expect(await t.decide(token, "approved")).toBe("ja_registrado");
    expect(await t.decide(token, "approved")).toBe("ja_registrado");
    const tasks = await t.rows("select title from tasks where opportunity_id=$1", [t.opp]);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toContain("Fechar pedido");
    const [s] = await t.rows("select s.name, s.kind from opportunities o join funnel_stages s on s.id=o.stage_id where o.id=$1", [t.opp]);
    expect(s).toEqual({ name: "Negociação", kind: "open" });
  });

  it("recusa tem estado próprio e não move o funil", async () => {
    const t = await setup();
    expect(await t.decide(await t.link(), "declined")).toBe("ok");
    expect(await t.rows("select declined from proposal_decisions")).toEqual([{ declined: true }]);
    const [s] = await t.rows("select s.name from opportunities o join funnel_stages s on s.id=o.stage_id where o.id=$1", [t.opp]);
    expect(s.name).toBe("Proposta enviada");
  });
});

describe("acompanhamento por e-mail", { timeout: 60_000 }, () => {
  it("assume o lugar do inbound, não duplica no WhatsApp e para no aceite", async () => {
    const t = await setup();
    await ensureDefaultCadences(t.db, t.ws);
    await t.pg.query("insert into activities (workspace_id,opportunity_id,kind,body,occurred_at) values ($1,$2,'note','x',now())", [t.ws, t.opp]);
    const inbound = await t.one("select id from cadences where workspace_id=$1 and purpose='inbound'", [t.ws]);
    const setStage = (name: string) => t.pg.query("update opportunities set stage_id=(select id from funnel_stages where workspace_id=$1 and name=$2) where id=$3", [t.ws, name, t.opp]);
    await setStage("Qualificada");
    const r = await enroll(t.db, t.ws, { cadenceId: inbound, opportunityId: t.opp, contactId: t.contact, now: NOW });
    if (!r.ok) throw new Error(r.reason);
    await setStage("Proposta enviada");
    expect((await mail(t)).status).toBe("sent");
    const key = `proposal:${t.quote}:${t.version}`;
    expect((await t.enrollments()).map((e) => [e.dedupe_key === key, e.status])).toEqual([[false, "stopped"], [true, "active"]]);
    await followProposal(t.db, t.ws, { contactId: t.contact, opportunityId: t.opp, quoteId: t.quote, versionId: t.version });
    expect(await t.rows("select 1 from sequences")).toHaveLength(0);
    await t.decide(await t.link(), "approved");
    expect((await t.enrollments()).every((e) => e.status === "stopped")).toBe(true);
  });

  it("simulação não inicia; recusa, revogação e versão nova encerram", async () => {
    const t = await setup();
    expect(await mail(t, t.version, true)).toEqual({ status: "simulated" });
    expect(await t.enrollments()).toHaveLength(0);
    await t.pg.query("delete from outreach_messages");
    expect((await mail(t)).status).toBe("sent");
    await t.decide(await t.link(), "declined");
    expect((await t.enrollments())[0].status).toBe("stopped");

    const v2 = await t.publish(2);
    // Outro dia: o teto é de um e-mail por endereço em 24 horas.
    expect((await mail(t, v2, false, new Date(NOW.getTime() + 2 * 86400_000))).status).toBe("sent");
    expect((await t.enrollments()).find((e) => e.dedupe_key.endsWith(v2))?.status).toBe("active");
    await t.pg.query("update proposal_links set revoked_at=now()");
    await advanceDue(t.db, t.ws, new Date(NOW.getTime() + 6 * 86400_000));
    expect((await t.enrollments()).find((e) => e.dedupe_key.endsWith(v2))).toMatchObject({ status: "stopped", stop_reason: expect.stringContaining("revogado") });
  });

  it("contato descadastrado não entra em acompanhamento", async () => {
    const t = await setup();
    await t.pg.query("insert into suppressions (workspace_id,channel,value,reason) values ($1,'any','maria@cliente.test','saiu')", [t.ws]);
    expect((await mail(t)).status).toBe("blocked");
    expect(await t.enrollments()).toHaveLength(0);
  });
});

describe("depois de inscrito", { timeout: 60_000 }, () => {
  const later = (days: number) => new Date(NOW.getTime() + days * 86400_000);

  it("gera o rascunho no D+2, respeita a parada de emergência", async () => {
    const t = await setup();
    expect((await mail(t)).status).toBe("sent");
    await advanceDue(t.db, t.ws, later(3));
    const [draft] = await t.rows<{ id: string }>("select id from outreach_messages where enrollment_id is not null and status='draft'");
    expect(draft).toBeDefined();
    await t.pg.query("insert into emergency_stops (workspace_id,channels,reason) values ($1,array['all'],'teste')", [t.ws]);
    const fake = { name: "fake", allowsCold: true, send: async () => ({ ok: true as const, id: "y" }) };
    expect((await sendDraft(t.db, t.ws, draft.id, { provider: fake, now: later(4) })).status).toBe("deferred");
  });

  it("resposta do cliente encerra", async () => {
    const t = await setup();
    expect((await mail(t)).status).toBe("sent");
    await t.pg.query("update radar_settings set channels = jsonb_set(channels, '{email,replyTo}', '\"r@marca.test\"')");
    const [sent] = await t.rows<{ id: string }>("select id from outreach_messages where status='sent'");
    await applyEvent(t.db, { type: "received", to: [`r+${sent.id}@marca.test`], from: "maria@cliente.test", text: "Recebi, obrigada" } as never,
      later(1), { read: async () => ({ text: "Recebi, obrigada", headers: {} }) } as never);
    expect((await t.enrollments())[0].status).toBe("stopped");
  });

  it("descadastro encerra", async () => {
    const t = await setup();
    expect((await mail(t)).status).toBe("sent");
    await optOut(t.db, t.ws, t.contact, "Pediu para sair");
    expect((await t.enrollments())[0].status).toBe("stopped");
  });

  it("versão nova troca de canal sem ficar sem acompanhamento, nos dois sentidos", async () => {
    const t = await setup();
    expect((await mail(t)).status).toBe("sent");
    const v2 = await t.publish(2);
    await followProposal(t.db, t.ws, { contactId: t.contact, opportunityId: t.opp, quoteId: t.quote, versionId: v2 });
    expect((await t.enrollments())[0].status).toBe("stopped");

    const automation = await t.one("insert into automations (workspace_id,kind,enabled,delay_hours) values ($1,'proposal_followup',true,24) returning id", [t.ws]);
    await t.pg.query("insert into sequences (workspace_id,automation_id,contact_id,opportunity_id,dedupe_key,next_at) values ($1,$2,$3,$4,$5,now())",
      [t.ws, automation, t.contact, t.opp, `proposal:${t.quote}:${v2}`]);
    const v3 = await t.publish(3);
    expect(await startEmailFollowUp(t.db, t.ws, { opportunityId: t.opp, contactId: t.contact, versionId: v3 })).toEqual({ ok: true });
    expect(await t.rows("select status from sequences")).toEqual([{ status: "stopped" }]);
  });
});

describe("versão publicada congelada", { timeout: 60_000 }, () => {
  it("foto, código, logo e impostos não mudam depois; PDF embute as imagens do armazenamento", async () => {
    const t = await setup();
    const token = await t.link();
    await t.pg.query("update products set code='OUTRO', photos=array['x/novo.jpg']");
    await t.pg.query("update workspaces set brand='{}' where id=$1", [t.ws]);
    await t.pg.query("update quote_versions set public_assets='{}' where id=$1", [t.version]);
    const p = await loadProposal(t.db, token);
    expect(p).toMatchObject({ codes: ["CN-1"], subtotal: 100000, taxes: "Impostos inclusos", logo: `https://banco.invalid/storage/v1/object/public/catalog/${t.ws}/brand/logo/a.png` });
    const asked: string[] = [];
    const file = await proposalFile(t.db, token, async (path) => (asked.push(path), path.endsWith(".png") ? png() : jpeg));
    const text = Buffer.from(file!.bytes).toString("latin1");
    expect(asked.sort()).toEqual([`${t.ws}/brand/logo/a.png`, `${t.ws}/p/a.jpg`]);
    for (const shown of ["CN-1", "40 un.", "Subtotal: R", "Impostos inclusos", "/DCTDecode", "/SMask"]) expect(text).toContain(shown);
    for (const hidden of ["77,77", "argem", "usto", "omiss"]) expect(text).not.toContain(hidden);
    const broken = await proposalFile(t.db, token, async () => Buffer.from("RIFFxxxxWEBP"));
    expect(Buffer.from(broken!.bytes).toString("latin1")).not.toContain("/XObject");
  });

  it("fotos grandes ficam de fora e o PDF continua pequeno", async () => {
    const t = await setup();
    const big = Buffer.concat([jpeg.subarray(0, -2), Buffer.alloc(4_000_000), jpeg.subarray(-2)]);
    const file = await proposalFile(t.db, await t.link(), async (path) => (path.endsWith(".png") ? png() : big));
    expect(file!.bytes.length).toBeLessThan(100_000);
    expect(Buffer.from(file!.bytes).toString("latin1")).toContain("/SMask");
  });

  it("sem a migração 0053: página, PDF, aceite e publicação continuam", async () => {
    const t = await setup();
    await t.pg.exec(`drop trigger freeze_public_assets on quote_versions; alter table quote_versions drop column public_assets;
      alter table proposal_decisions drop column declined`);
    const token = await t.link();
    expect(await loadProposal(t.db, token)).toMatchObject({ state: "ok", codes: ["CN-1"], taxes: "Impostos inclusos" });
    expect((await proposalFile(t.db, token, async () => jpeg))!.bytes.length).toBeGreaterThan(500);
    expect(await t.decide(token, "declined")).toBe("ok");
    expect(await t.publish(2)).toBeTruthy();
  });

  it("logo externo é copiado antes de publicar", async () => {
    const t = await setup();
    await t.pg.query("update workspaces set brand='{\"logo_url\":\"https://fora.test/l.png\"}' where id=$1", [t.ws]);
    const id = await t.one("insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until) values ($1,$2,2,'[]',0,$3) returning id", [t.ws, t.quote, day(5)]);
    const uploaded: string[] = [];
    const admin = { ...t.db, from: t.db.from.bind(t.db), storage: { from: () => ({ upload: async (path: string) => (uploaded.push(path), { error: null }) }) } };
    await copyExternalLogo(() => admin as never, t.ws, id, "https://fora.test/l.png", async () => png());
    await t.pg.query("update quote_versions set status='published', supply_confirmed=true where id=$1", [id]);
    const [v] = await t.rows<{ public_assets: { logo: unknown } }>("select public_assets from quote_versions where id=$1", [id]);
    expect(v.public_assets.logo).toEqual({ path: uploaded[0] });
  });
});

describe("imagens do PDF", () => {
  it("sem imagens o PDF é o de sempre; arquivo quebrado é ignorado", () => {
    const doc = { title: "T", intro: "I", sections: [{ heading: "H", items: ["a"] }], notes: [] };
    expect(renderPdf(doc, { images: [[null]] })).toEqual(renderPdf(doc));
    expect(pdfImage(jpeg)).toMatchObject({ width: 6, height: 4 });
    expect(pdfImage(png().subarray(0, 40))).toBeNull();
    expect(pdfImage(jpeg.subarray(0, 8))).toBeNull();
  });
});
