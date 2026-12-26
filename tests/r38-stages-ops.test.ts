import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { applyCorrection } from "@/modules/attendance/corrections";
import { detectCorrections } from "@/modules/attendance/review";
import { qualifyLead } from "@/modules/attendance/service";
import { advanceStage, createOpportunity, ensureStages, moveStage } from "@/modules/crm/service";
import { canonicalStage, stageByKey } from "@/modules/crm/stages";
import { countVisit, deliver, submitCapture } from "@/modules/materials/capture";
import { approveExperiment, EXPERIMENT_COLS, rollbackExperiment, startExperiment, type Experiment } from "@/modules/learning/experiments";
import { applyReview, createMeeting, extractFacts, getMeeting, relinkMeeting } from "@/modules/meetings/service";
import { FUNNEL_EVENT_VERSION, loadFunnelEvents } from "@/modules/reports/events";
import { approvePlan, assignStep, createPlan, loadPlans, syncPlans } from "@/modules/seasonal/service";
import { stepState } from "@/modules/seasonal/rules";
import { generate, publish, report } from "@/modules/materials/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string, other: string, user: string;
const TZ = "America/Sao_Paulo";
const one = async <T = string>(sql: string, p: unknown[] = []) => Object.values((await pg.query<Record<string, T>>(sql, p)).rows[0] ?? {})[0] as T;
const company = (w: string, name: string) => one("insert into companies (workspace_id,name) values ($1,$2) returning id", [w, name]);
const opp = async (title: string, companyId?: string) => {
  const r = await createOpportunity(db, ws, { title, signal: "confirmed_interest", signalReason: "t", companyId: companyId ?? null });
  return (r as { id: string }).id;
};

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "r38"));
  other = (await seedWorkspace(pg, "r38-b")).ws;
  const stages = [["Oportunidade", "open"], ["Contato iniciado", "open"], ["Qualificada", "open"], ["Cotação", "open"],
    ["Proposta enviada", "open"], ["Negociação", "open"], ["Ganha", "won"], ["Perdida", "lost"]];
  for (const [i, [name, kind]] of stages.entries()) {
    await pg.query("insert into funnel_stages (workspace_id,name,position,kind) values ($1,$2,$3,$4)", [ws, name, i + 1, kind]);
  }
}, 60_000);

describe("etapas com identidade estável (R38-12)", () => {
  it("renomear não muda avanço, eventos nem regras", async () => {
    const o = await opp("renomeada");
    await moveStage(db, db, ws, o, "Perdida", "preço");
    await moveStage(db, db, ws, o, "Oportunidade");
    await pg.query("update funnel_stages set name = 'Fechando condições' where workspace_id = $1 and name = 'Negociação'", [ws]);
    await pg.query("update funnel_stages set name = 'Descartada' where workspace_id = $1 and name = 'Perdida'", [ws]);
    await pg.query("update funnel_stages set name = 'Lead bom' where workspace_id = $1 and name = 'Qualificada'", [ws]);
    expect(await advanceStage(db, db, ws, o, "Qualificada")).toBe(true);
    expect(await one("select qualified_at is not null from opportunities where id = $1", [o])).toBe(true);
    expect(await advanceStage(db, db, ws, o, "Negociação")).toBe(true);
    const stages = await ensureStages(db, ws);
    expect(canonicalStage(stageByKey(stages, "negotiation")!)).toBe("Negociação");
    const events = (await loadFunnelEvents(db, ws, { from: "2000-01-01", to: "2100-01-01", timezone: TZ })).filter((e) => e.opportunityId === o);
    expect(events.map((e) => e.stage)).toEqual(expect.arrayContaining(["negotiation", "lost", "reopened"]));
    expect(events.every((e) => e.version === FUNNEL_EVENT_VERSION)).toBe(true);
  });

  it("sem a 0061, o nome padrão continua valendo", () => {
    const stages = [{ name: "Negociação", id: "1" }];
    expect(stageByKey(stages, "negotiation")?.id).toBe("1");
    expect(canonicalStage(stages[0])).toBe("Negociação");
  });

  it("experimento: só começa aprovado, o banco recusa e a reversão fica registrada", async () => {
    const id = await one(`insert into experiments (workspace_id,name,hypothesis,metric,variants,result) values ($1,'E','h','reply','["a","b"]','{"config":{"days":10}}') returning id`, [ws]);
    const load = async () => (await db.from("experiments").select(EXPERIMENT_COLS).eq("id", id).single()).data as Experiment;
    await expect(startExperiment(db, ws, await load())).rejects.toThrow("aprovar");
    await expect(asUser(pg, user, () => pg.query("update experiments set status = 'running', started_at = now() where id = $1", [id]))).rejects.toThrow("aprovação");
    await approveExperiment(db, ws, await load(), user);
    await asUser(pg, user, () => pg.query("update experiments set status = 'running', started_at = now() where id = $1", [id]));
    await rollbackExperiment(db, ws, await load(), user, "piorou a resposta");
    const after = await load();
    expect(after.status).toBe("stopped");
    expect((after.result as { rollback: { control: string } }).rollback.control).toBe("a");
    await expect(rollbackExperiment(db, ws, after, user, "de novo")).rejects.toThrow("já foi registrada");
    await expect(asUser(pg, user, () => pg.query("update experiments set result = result - 'rollback' where id = $1", [id]))).rejects.toThrow("reversão");
    expect(typeof startExperiment).toBe("function");
  });
});

describe("atendimento: revisão interna e correções (R38-06)", () => {
  it("detecta a correção, não a aplica sozinho e não mostra nada ao cliente", async () => {
    const o = await opp("correção");
    await pg.query("update opportunities set desired_delivery = '2027-03-10' where id = $1", [o]);
    const contact = await one("insert into contacts (workspace_id,name,source) values ($1,'Bia','t') returning id", [ws]);
    await pg.query("update opportunities set contact_id = $1 where id = $2", [contact, o]);
    const conv = await one("insert into conversations (workspace_id,contact_id,opportunity_id,phone) values ($1,$2,$3,'+5511999990000') returning id", [ws, contact, o]);
    await pg.query("insert into messages (workspace_id,conversation_id,direction,body,status,created_at) values ($1,$2,'in','Preciso receber até 10/03/2027','received','2026-12-01')", [ws, conv]);
    await pg.query("insert into messages (workspace_id,conversation_id,direction,body,status,created_at) values ($1,$2,'in','Mudou: agora é 20/02/2027, entregar em Campinas','received','2026-12-02')", [ws, conv]);
    const q = (await qualifyLead(db, ws, o, { timezone: TZ }))!;
    const data = await one<{ review: { corrections: { field: string; to: string }[]; needsReview: boolean } }>("select data from lead_qualifications where opportunity_id = $1", [o]);
    expect(data.review.needsReview).toBe(true);
    expect(data.review.corrections).toEqual(expect.arrayContaining([expect.objectContaining({ field: "needed_by", to: "2027-02-20" })]));
    expect(q.suggestedReply).not.toMatch(/confiança|diverge/i);
    expect(await one("select desired_delivery::text from opportunities where id = $1", [o])).toBe("2027-03-10");
  });

  it("atualiza rascunho; proposta aceita fica intacta e vira tarefa", async () => {
    const o = await opp("proposta aceita");
    const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'x') returning id", [ws, o]);
    const v1 = await one(`insert into quote_versions (workspace_id,quote_id,version,items,status,valid_until,delivery_estimate,total_cents)
      values ($1,$2,1,'[]','approved','2027-01-01','2027-03-01',100) returning id`, [ws, quote]);
    const r = await applyCorrection(db, ws, o, { neededBy: "2027-02-01", destination: "Santos" });
    expect(r).toMatchObject({ reviewTasks: 1, draftsUpdated: 0 });
    expect(await one("select delivery_estimate::text from quote_versions where id = $1", [v1])).toBe("2027-03-01");
    expect(await one("select delivery_destination from opportunities where id = $1", [o])).toBe("Santos");
    expect(await one("select body from activities where opportunity_id = $1 and kind = 'correction'", [o])).toContain("→");
    expect((await applyCorrection(db, ws, o, { neededBy: "2027-02-01", destination: "Santos" })).changes).toEqual([]);
    expect(Number(await one("select count(*) from tasks where opportunity_id = $1", [o]))).toBe(1);

    const d = await opp("rascunho");
    const q2 = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'x') returning id", [ws, d]);
    const draft = await one(`insert into quote_versions (workspace_id,quote_id,version,items,valid_until,total_cents) values ($1,$2,1,'[]','2027-01-01',0) returning id`, [ws, q2]);
    expect(await applyCorrection(db, ws, d, { neededBy: "2027-02-05" })).toMatchObject({ draftsUpdated: 1, reviewTasks: 0 });
    expect(await one("select needs_margin_approval from quote_versions where id = $1", [draft])).toBe(true);
  });
});

describe("permissões reais (R38-06 e R38-12)", () => {
  const member = async (role: string) => {
    const id = crypto.randomUUID();
    await pg.query("insert into auth.users (id,email) values ($1,$2)", [id, `${role}-${id}@teste.invalid`]);
    await pg.query("insert into memberships (workspace_id,user_id,role) values ($1,$2,$3)", [ws, id, role]);
    return id;
  };

  it("gestor não cria experimento já em andamento nem com aprovação forjada", async () => {
    const manager = await member("commercial_manager");
    const insert = (extra: string, value: string) => asUser(pg, manager, () => pg.query(
      `insert into experiments (workspace_id,name,hypothesis,metric,variants,${extra}) values ($1,'F-${extra}','h','reply','["a","b"]',${value})`, [ws]));
    await expect(insert("status", "'running'")).rejects.toThrow("rascunho");
    await expect(insert("result", `'{"approval":{"by":"x"}}'`)).rejects.toThrow("rascunho");
  });

  it("vendedor aplica a correção sem alterar margem aprovada nem link no ar", async () => {
    const sales = await member("sales");
    const o = await opp("margem aprovada");
    const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'x') returning id", [ws, o]);
    await pg.query(`insert into quote_versions (workspace_id,quote_id,version,items,status,valid_until,total_cents)
      values ($1,$2,1,'[]','published','2027-01-01',100)`, [ws, quote]);
    const draft = await one(`insert into quote_versions (workspace_id,quote_id,version,items,valid_until,total_cents,margin_approved_by)
      values ($1,$2,2,'[]','2027-01-01',100,$3) returning id`, [ws, quote, user]);
    const r = await asUser(pg, sales, () => applyCorrection(db, ws, o, { neededBy: "2027-02-01" }));
    expect(r).toMatchObject({ draftsUpdated: 0, reviewTasks: 2 });
    expect(await one("select needs_margin_approval from quote_versions where id = $1", [draft])).toBe(false);
  });

  it('"mudou de 10/03 para 20/02" propõe a data nova', () => {
    const lead = { opp: { desired_delivery: "2027-03-10" }, request: null,
      messages: [{ id: "m", body: "Mudou de 10/03 para 20/02", created_at: "2026-12-02T00:00:00Z" }] } as never;
    expect(detectCorrections(lead, "2026-12-26")).toEqual([expect.objectContaining({ field: "needed_by", to: "2027-02-20" })]);
  });
});

describe("reunião: troca de vínculo (R38-11)", () => {
  it("exige confirmação e escopo, move tarefa e memória sem duplicar", async () => {
    const a = await company(ws, "Cliente A"), b = await company(ws, "Cliente B"), foreign = await company(other, "De fora");
    const oa = await opp("da A", a), ob = await opp("da B", b);
    const id = await createMeeting(db, ws, { title: "R", heldOn: "2026-12-20", opportunityId: oa, basis: "transcript_provided",
      consentConfirmed: true, purpose: "t", retentionDays: 30, userId: user, transcript: "Ana: Precisamos de 200 canecas até 10/03\nBruno: Vou enviar a proposta amanhã" });
    await extractFacts(db, ws, id);
    const facts = (await getMeeting(db, ws, id))!.facts;
    await applyReview(db, ws, id, { userId: user, decisions: facts.map((f) => ({ id: f.id, approve: true, task: true })) });
    const tasks = () => one<string>("select count(*) from tasks where opportunity_id in ($1,$2)", [oa, ob]).then(Number);
    const before = await tasks();
    await expect(relinkMeeting(db, ws, id, { opportunityId: ob, companyId: null, confirmed: false })).rejects.toThrow("Confirme");
    await expect(relinkMeeting(db, ws, id, { opportunityId: null, companyId: foreign, confirmed: true })).rejects.toThrow("Empresa não encontrada");
    await expect(relinkMeeting(db, ws, id, { opportunityId: ob, companyId: a, confirmed: true })).rejects.toThrow("outra empresa");
    const r = await relinkMeeting(db, ws, id, { opportunityId: ob, companyId: null, confirmed: true });
    expect(r.notes.join(" ")).toContain("oportunidade anterior");
    expect((await getMeeting(db, ws, id))!.company_id).toBe(b);
    expect(await tasks()).toBe(before);
    expect(Number(await one("select count(*) from tasks where opportunity_id = $1", [oa]))).toBe(0);
    expect(Number(await one("select count(*) from company_memory where company_id = $1 and source_id like 'meeting:%'", [a]))).toBe(0);
    await applyReview(db, ws, id, { userId: user, decisions: facts.map((f) => ({ id: f.id, approve: true, task: true })) });
    expect(await tasks()).toBe(before);
  });
});

describe("campanha sazonal: responsável, estado e replanejamento (R38-14)", () => {
  it("cada passo tem responsável; adiar reabre a aprovação sem duplicar passos", async () => {
    const event = await one(`insert into calendar_events (workspace_id,name,year,starts_on,month,source_name) values ($1,'Feira',2027,'2027-09-10',9,'t') returning id`, [ws]);
    const { id } = await createPlan(db, ws, event, { userId: user, timezone: TZ });
    await approvePlan(db, ws, id, user, TZ);
    let plan = (await loadPlans(db, ws)).find((p) => p.id === id)!;
    expect(plan.steps.every((s) => s.owner_id === user)).toBe(true);
    const step = plan.steps[0];
    await assignStep(db, ws, step.id, "agent:market");
    await expect(assignStep(db, ws, step.id, crypto.randomUUID())).rejects.toThrow("não faz parte");
    await pg.query("update calendar_events set starts_on = '2027-10-10', month = 10 where id = $1", [event]);
    expect(await syncPlans(db, ws)).toBe(1);
    expect(await syncPlans(db, ws)).toBe(0);
    plan = (await loadPlans(db, ws)).find((p) => p.id === id)!;
    expect(plan.status).toBe("planned");
    expect(plan.steps.find((s) => s.key === "aprovar")!.done_at).toBeNull();
    expect(plan.steps[0].owner_agent).toBe("market");
    expect(new Set(plan.steps.map((s) => s.key)).size).toBe(plan.steps.length);
    expect(stepState({ position: 1, due_on: "2027-01-01", done_at: null }, [], "planned", "2027-02-01")).toBe("atrasado");
    expect(stepState({ position: 1, due_on: "2027-03-01", done_at: null }, [{ position: 0, done_at: null }], "planned", "2027-02-01")).toBe("aguardando etapa anterior");
  });
});

describe("materiais: robôs e entregas repetidas (R38-17)", () => {
  it("separa visita de robô e conta uma entrega por contato", async () => {
    await pg.query("insert into products (workspace_id,name,slug,published) values ($1,'Caneca','caneca',true)", [ws]);
    const id = await generate(db, ws, "gift_guide", { userId: user, siteBase: "https://radar.invalid" });
    await publish(db, ws, id, user, { facts: true, brand: true, rights: true });
    const slug = await one("select slug from materials where id = $1", [id]);
    await countVisit(db, ws, slug, new Date(), true);
    await countVisit(db, ws, slug);
    const tokens: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = await submitCapture(db, { slug: "r38", material: slug, idempotency_key: crypto.randomUUID(), name: "Caio", phone: "11988887777" });
      tokens.push((r as { token: string }).token);
    }
    await deliver(db, tokens[0], new Date(), true);
    expect(Number(await one("select count(*) from material_downloads where delivered_at is not null and workspace_id = $1", [ws]))).toBe(0);
    for (const t of tokens) await deliver(db, t);
    const row = (await report(db, ws)).bySlug.find((r) => r.slug === slug)!;
    expect(row).toMatchObject({ visits: 1, robots: 1, rawVisits: 2, delivered: 2, uniqueDelivered: 1 });
  });
});

describe("sem a migração 0061", () => {
  it("atendimento, sazonal e visitas seguem; destino fica só no histórico", async () => {
    await pg.exec(`drop trigger stage_key on funnel_stages; drop trigger activity_stage on activities;
      drop function private.set_stage_key(); drop function private.set_activity_stage(); drop index funnel_stages_key;
      alter table funnel_stages drop column key; alter table activities drop column stage_id;
      alter table opportunities drop column delivery_destination; alter table seasonal_steps drop column owner_id, drop column owner_agent;
      drop function count_material_visit; alter table material_visits drop column robot_visits;
      create function count_material_visit(p_ws uuid, p_material uuid, p_slug text, p_day date) returns void language sql as
      $$ insert into public.material_visits as v (workspace_id, material_id, slug, day) values (p_ws, p_material, p_slug, p_day)
         on conflict (workspace_id, material_id, day) do update set visits = v.visits + 1 $$;`);
    const old = pgClient(pg);
    const o = await opp("antiga");
    expect(await advanceStage(old, old, ws, o, "Cotação")).toBe(true);
    const r = await applyCorrection(old, ws, o, { destination: "Santos" });
    expect(r.changes).toHaveLength(1);
    expect((await applyCorrection(old, ws, o, { destination: "Santos" })).changes).toEqual([]);
    await qualifyLead(old, ws, o, { timezone: TZ });
    const event = await one(`insert into calendar_events (workspace_id,name,year,starts_on,month,source_name) values ($1,'Congresso',2027,'2027-09-10',9,'t') returning id`, [ws]);
    const { id } = await createPlan(old, ws, event, { userId: user, timezone: TZ });
    expect((await loadPlans(old, ws)).find((p) => p.id === id)!.steps.length).toBeGreaterThan(0);
    await expect(assignStep(old, ws, (await loadPlans(old, ws)).find((p) => p.id === id)!.steps[0].id, null)).rejects.toThrow("0061");
    const slug = await one("select slug from materials where workspace_id = $1 and status = 'published'", [ws]);
    await countVisit(old, ws, slug, new Date(), true);
    await countVisit(old, ws, slug);
    expect((await report(old, ws)).bySlug.find((x) => x.slug === slug)).toMatchObject({ visits: 2, robots: null });
  });
});
