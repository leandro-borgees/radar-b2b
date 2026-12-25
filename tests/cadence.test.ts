import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { channelBlock, contactBlock } from "@/modules/cadence/eligibility";
import { DEFAULT_CADENCES, nextAt, simulate, stopReason } from "@/modules/cadence/rules";
import { advanceDue, discardDraft, ensureDefaultCadences, enroll, markDone, optOut, scheduleReevaluation } from "@/modules/cadence/service";
import { loadCentral } from "@/app/(app)/hoje/data";
import { loadSuppressions } from "@/modules/cadence/context";
import { buildQueue, type QueueRow } from "@/modules/crm/queue";
import { rescore } from "@/modules/scoring/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const contact = { email: "ana@x.com", phone: "5511999990000", whatsapp_permission: "unknown" };

describe("elegibilidade", () => {
  it("WhatsApp exige permissão; atendimento não libera prospecção", () => {
    expect(channelBlock("whatsapp", contact, [], "inbound")).toContain("permissão");
    const t = { ...contact, whatsapp_permission: "transactional" };
    expect(channelBlock("whatsapp", t, [], "prospecting")).toContain("permissão");
    expect(channelBlock("whatsapp", t, [], "proposal")).toBeNull();
    expect(channelBlock("whatsapp", { ...contact, whatsapp_permission: "marketing" }, [], "prospecting")).toBeNull();
  });
  it("descadastro e supressão bloqueiam todos os canais", () => {
    for (const s of [[{ channel: "email", value: "ANA@x.com" }], [{ channel: "phone", value: "+55 11 99999-0000" }]]) {
      for (const ch of ["email", "call", "whatsapp", "visit"] as const) expect(channelBlock(ch, contact, s, "prospecting")).toContain("supressão");
    }
    expect(contactBlock({ ...contact, whatsapp_permission: "opted_out" }, [])).toContain("descadastro");
    // Mesmo número sem o 9º dígito continua suprimido.
    expect(contactBlock(contact, [{ channel: "phone", value: "551199990000" }])).toContain("supressão");
  });
});

describe("regras de cadência", () => {
  const facts = { purpose: "prospecting" as const, stageKind: "open", stageName: "Oportunidade", replied: false, blocked: null, needsTriage: false, protectedAccount: false, needsHuman: false };
  it("interrompe por resposta, negociação, ganho e perda", () => {
    expect(stopReason(facts)).toBeNull();
    for (const o of [{ replied: true }, { stageName: "Negociação" }, { stageName: "Cotação" }, { stageKind: "won" }, { stageKind: "lost" }, { blocked: "x" }]) {
      expect(stopReason({ ...facts, ...o })?.status).toBe("stopped");
    }
    expect(stopReason({ ...facts, purpose: "proposal", stageName: "Proposta enviada" })).toBeNull();
    expect(stopReason({ ...facts, needsHuman: true })?.status).toBe("paused");
  });
  it("padrão D0/D3/D7/D12 e inbound D1/D3/D7, sem acumular atrasados", () => {
    expect(DEFAULT_CADENCES[0].steps.map((s) => s.day)).toEqual([0, 3, 7, 12]);
    expect(DEFAULT_CADENCES[1].steps.map((s) => s.day)).toEqual([1, 3, 7]);
    const steps = DEFAULT_CADENCES[0].steps, start = new Date("2027-01-01T00:00:00Z");
    expect(nextAt(start, steps, 0, new Date("2027-01-20T00:00:00Z"))?.toISOString()).toBe("2027-01-23T00:00:00.000Z");
    expect(nextAt(start, steps, 3, start)).toBeNull();
    expect(simulate(steps, start)[3].at).toBe("2027-01-13T00:00:00.000Z");
  });
});

describe("cadência no banco", () => {
  let pg: PGlite, db: SupabaseClient, ws: string, user: string, stages: Record<string, string>, cadence: string;
  const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql + " returning id", p)).rows[0].id;
  const count = async (table: string, where: string, p: unknown[]) =>
    Number((await pg.query<{ n: string }>(`select count(*) n from ${table} where ${where}`, p)).rows[0].n);
  const lead = async (email: string, permission = "unknown") => {
    const c = await one("insert into contacts (workspace_id,name,email,phone,source,whatsapp_permission) values ($1,'Ana',$2,$3,'t',$4)",
      [ws, email, `5511${Math.floor(1e8 + Math.random() * 8e8)}`, permission]);
    const o = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id) values ($1,$2,$3,'r',$4)", [ws, stages.open, email, c]);
    return { c, o };
  };
  const state = async (id: string) => (await pg.query<{ status: string; stop_reason: string | null; step: number }>(
    "select status,stop_reason,step from cadence_enrollments where id=$1", [id])).rows[0];
  const start = async (o: string, now = new Date()) => {
    const r = await enroll(db, ws, { opportunityId: o, cadenceId: cadence, now });
    if (!r.ok) throw new Error(r.reason);
    return r.id;
  };
  const later = () => new Date(Date.now() + 60_000);

  beforeAll(async () => {
    pg = await freshDb();
    ({ ws, user } = await seedWorkspace(pg, "cad"));
    db = pgClient(pg);
    stages = {};
    for (const [key, name, kind, pos] of [["open", "Oportunidade", "open", 1], ["neg", "Negociação", "open", 2], ["won", "Ganha", "won", 3], ["lost", "Perdida", "lost", 4]] as const) {
      stages[key] = await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,$2,$3,$4)", [ws, name, kind, pos]);
    }
    await ensureDefaultCadences(db, ws);
    await ensureDefaultCadences(db, ws);
    expect(await count("cadences", "workspace_id=$1", [ws])).toBe(DEFAULT_CADENCES.length);
    cadence = (await pg.query<{ id: string }>("select id from cadences where workspace_id=$1 and name='Prospecção'", [ws])).rows[0].id;
  }, 60_000);

  it("é idempotente e não empilha passos", async () => {
    const { o } = await lead("idem@x.com");
    const id = await start(o);
    await Promise.all([advanceDue(db, ws, later()), advanceDue(db, ws, later())]);
    await advanceDue(db, ws, later());
    expect(await count("tasks", "opportunity_id=$1", [o])).toBe(1);
    expect(await count("outreach_messages", "opportunity_id=$1", [o])).toBe(1);
    expect((await state(id)).step).toBe(1);
    // D3 não sai com D0 aberto.
    await advanceDue(db, ws, new Date(Date.now() + 4 * 86_400_000));
    expect(await count("tasks", "opportunity_id=$1", [o])).toBe(1);
    expect((await enroll(db, ws, { opportunityId: o, cadenceId: cadence })).ok).toBe(false);
    expect(await count("outreach_messages", "status in ('sent','simulated') and workspace_id=$1", [ws])).toBe(0);
  });

  it("para em resposta, negociação, ganho e perda", async () => {
    const cases: [string, (o: string) => Promise<unknown>, string][] = [
      ["resp@x.com", (o) => pg.query("insert into activities (workspace_id,opportunity_id,kind,occurred_at) values ($1,$2,'return_manual',now() + interval '1 second')", [ws, o]), "resposta"],
      ["neg@x.com", (o) => pg.query("update opportunities set stage_id=$1 where id=$2", [stages.neg, o]), "Negociação"],
      ["won@x.com", (o) => pg.query("update opportunities set stage_id=$1 where id=$2", [stages.won, o]), "ganha"],
      ["lost@x.com", (o) => pg.query("update opportunities set stage_id=$1 where id=$2", [stages.lost, o]), "perdida"],
    ];
    for (const [email, change, reason] of cases) {
      const { o } = await lead(email);
      const id = await start(o);
      await change(o);
      await advanceDue(db, ws, later());
      const s = await state(id);
      expect(s.status).toBe("stopped");
      expect(s.stop_reason).toContain(reason);
      expect(await count("tasks", "opportunity_id=$1", [o])).toBe(0);
    }
  });

  it("descadastro encerra, bloqueia o registro e impede reinício, mesmo com contato recriado", async () => {
    const { c, o } = await lead("sai@x.com");
    const id = await start(o);
    await advanceDue(db, ws, later());
    await optOut(db, ws, c, "pediu para sair");
    expect((await state(id)).status).toBe("stopped");
    expect(await count("outreach_messages", "opportunity_id=$1 and status='draft'", [o])).toBe(0);
    const proposal = (await pg.query<{ id: string }>("select id from cadences where workspace_id=$1 and name='Proposta'", [ws])).rows[0].id;
    expect((await enroll(db, ws, { opportunityId: o, cadenceId: proposal })).ok).toBe(false);
    await pg.query("delete from contacts where id=$1", [c]);
    const again = await lead("SAI@x.com", "marketing");
    const r = await enroll(db, ws, { opportunityId: again.o, cadenceId: cadence });
    expect(r.ok).toBe(false);
    // Supressão não é apagada pela API.
    await asUser(pg, user, () => pg.query("delete from suppressions where workspace_id=$1", [ws]));
    expect(await count("suppressions", "value='sai@x.com' and workspace_id=$1", [ws])).toBe(1);
  });

  it("recusa no servidor o registro de WhatsApp sem permissão e aceita o contato permitido", async () => {
    const { c, o } = await lead("wa@x.com");
    const msg = async (channel: string) => one(
      "insert into outreach_messages (workspace_id,opportunity_id,contact_id,channel,body) values ($1,$2,$3,$4,'oi')", [ws, o, c, channel]);
    const refused = await markDone(db, ws, await msg("whatsapp"), "");
    expect(refused).toMatchObject({ ok: false });
    expect((await markDone(db, ws, await msg("email"), "enviei")).ok).toBe(true);
    expect(await count("opportunities", "id=$1 and first_response_at is not null", [o])).toBe(1);
  });

  const cadenceId = async (name: string) =>
    (await pg.query<{ id: string }>("select id from cadences where workspace_id=$1 and name=$2", [ws, name])).rows[0].id;

  it("recusa contato de outra empresa", async () => {
    const mine = await lead("dono@x.com"), other = await lead("outro@x.com");
    const r = await enroll(db, ws, { opportunityId: mine.o, contactId: other.c, cadenceId: cadence });
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("Contato inválido") });
  });

  it("resposta depois do último passo recusa o registro", async () => {
    const { c, o } = await lead("ultimo@x.com");
    const id = await start(o);
    await pg.query("update cadence_enrollments set status='done' where id=$1", [id]);
    const m = await one("insert into outreach_messages (workspace_id,enrollment_id,opportunity_id,contact_id,channel,body) values ($1,$2,$3,$4,'email','oi')", [ws, id, o, c]);
    await pg.query("insert into activities (workspace_id,opportunity_id,kind,occurred_at) values ($1,$2,'return_manual',now() + interval '1 second')", [ws, o]);
    expect((await markDone(db, ws, m, "")).ok).toBe(false);
    expect(await count("outreach_messages", "id=$1 and status='discarded'", [m])).toBe(1);
  });

  it("recompra e proposta exigem registro que as comprove", async () => {
    const { o } = await lead("semprova@x.com");
    for (const name of ["Recompra", "Proposta"]) {
      expect((await enroll(db, ws, { opportunityId: o, cadenceId: await cadenceId(name) })).ok).toBe(false);
    }
  });

  it("descartar o rascunho libera o próximo passo", async () => {
    const { o } = await lead("descarta@x.com");
    const id = await start(o);
    await advanceDue(db, ws, later());
    const draft = (await pg.query<{ id: string }>("select id from outreach_messages where opportunity_id=$1", [o])).rows[0].id;
    expect(await discardDraft(db, ws, draft)).toBe(true);
    await advanceDue(db, ws, new Date(Date.now() + 4 * 86_400_000));
    expect((await state(id)).step).toBe(2);
  });

  it("liberada a triagem, o recálculo devolve o lead à fila", async () => {
    const { o } = await lead("triagem@x.com");
    const queued = async () => {
      const rows = (await pg.query<QueueRow>("select id,score_detail from opportunities where id=$1", [o])).rows;
      return buildQueue(rows.map((r) => ({ ...r, companies: null, events: null })), { contact: "todos", owner: "todas" }, user).length;
    };
    await pg.query("update opportunities set needs_triage=true where id=$1", [o]);
    await rescore(db, ws, [o]);
    expect(await queued()).toBe(0);
    await pg.query("update opportunities set needs_triage=false where id=$1", [o]);
    await rescore(db, ws, [o]);
    expect(await queued()).toBe(1);
  });

  it("inbound respondido por mensagem não aparece como atrasado", async () => {
    const { c, o } = await lead("inbound@x.com");
    await pg.query("update opportunities set signal='quote_received' where id=$1", [o]);
    const workspace = { id: ws, timezone: "America/Sao_Paulo", commercial_rules: {} };
    const find = async () => (await loadCentral(db, workspace)).find((i) => i.key === o)!;
    expect((await find()).sections).toContain("inbound");
    const conversation = await one("insert into conversations (workspace_id,contact_id,opportunity_id,phone) values ($1,$2,$3,'5511900000000')", [ws, c, o]);
    await pg.query("insert into messages (workspace_id,conversation_id,direction,body) values ($1,$2,'out','oi')", [ws, conversation]);
    expect((await find()).sections).not.toContain("inbound");
  });

  it("lê todas as supressões além do limite de 1000 linhas", async () => {
    const all = Array.from({ length: 2300 }, (_, i) => ({ channel: "any", value: `p${i}@x.com` }));
    const capped = { select: () => capped, eq: () => capped, order: () => capped,
      range: async (a: number, b: number) => ({ data: all.slice(a, Math.min(b + 1, a + 1000)), error: null }) };
    expect(await loadSuppressions({ from: () => capped } as unknown as SupabaseClient, ws)).toHaveLength(2300);
  });

  it("reavaliação só após concluir, com justificativa e entre 30 e 90 dias", async () => {
    const { o } = await lead("re@x.com");
    const id = await start(o);
    const ask = (days: number, justification: string) => scheduleReevaluation(db, ws, { enrollmentId: id, days, justification });
    expect((await ask(60, "cliente pediu retorno no trimestre")).ok).toBe(false);
    await pg.query("update cadence_enrollments set status='done' where id=$1", [id]);
    expect((await ask(10, "cliente pediu retorno no trimestre")).ok).toBe(false);
    expect((await ask(60, "curta")).ok).toBe(false);
    expect((await ask(60, "cliente pediu retorno no trimestre")).ok).toBe(true);
    expect((await ask(60, "cliente pediu retorno no trimestre")).ok).toBe(false);
  });
});
