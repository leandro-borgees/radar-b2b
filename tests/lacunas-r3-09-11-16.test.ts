import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import type { AiDeps } from "@/modules/ai/client";
import { addFact, loadMemory } from "@/modules/companies/memory";
import { buildBriefing } from "@/modules/director/briefing";
import { extract } from "@/modules/meetings/extract";
import { applyReview, createMeeting, extractFacts, getMeeting, revoke } from "@/modules/meetings/service";
import { executePurge, PURGE_KIND, previewPurge, requestPurge } from "@/modules/privacy/retention";
import { anonymizeSubject, exportSubject } from "@/modules/privacy/service";
import { feedbackReport } from "@/modules/reputation/report";
import { addFeedback, authorizeTestimonial, publicTestimonials, removeContent, revokeTestimonials } from "@/modules/reputation/service";
import { approveVersion, liveLanding, publish, saveDraft, startExperiment } from "@/modules/site/landing";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: ReturnType<typeof pgClient>, A: string, B: string, user: string, company: string, contact: string, opp: string, product: string;
const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql, p)).rows[0].id;
const today = "2026-12-26";

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws: A, user } = await seedWorkspace(pg, "lac-a"));
  B = (await seedWorkspace(pg, "lac-b")).ws;
  company = await one("insert into companies (workspace_id,name) values ($1,'Cliente') returning id", [A]);
  contact = await one("insert into contacts (workspace_id,company_id,name,source,email) values ($1,$2,'Joana Prado','t','joana@cliente.invalid') returning id", [A, company]);
  await one("insert into contacts (workspace_id,company_id,name,source,whatsapp_permission) values ($1,$2,'Saiu Fora','t','opted_out') returning id", [A, company]);
  const stage = await one("insert into funnel_stages (workspace_id,name,position) values ($1,'Novo',1) returning id", [A]);
  opp = await one("insert into opportunities (workspace_id,company_id,contact_id,stage_id,title,signal_reason) values ($1,$2,$3,$4,'Op','t') returning id", [A, company, contact, stage]);
  product = await one("insert into products (workspace_id,name,slug) values ($1,'Caneca','caneca') returning id", [A]);
}, 60_000);

describe("memória", () => {
  it("linha do tempo traz documentos e contatos autorizados, sem e-mail", async () => {
    await pg.query("insert into attachments (workspace_id,opportunity_id,storage_path,file_name,mime_type,size_bytes) values ($1,$2,$3,'briefing.pdf','application/pdf',1)",
      [A, opp, `${A}/briefing.pdf`]);
    const labels = (await loadMemory(db, A, company, today))!.timeline.map((t) => t.label).join("|");
    expect(labels).toContain("Documento anexado: briefing.pdf");
    expect(labels).toContain("Contato: Joana Prado");
    expect(labels).not.toContain("Saiu Fora");
    expect(labels).not.toContain("@");
  });

  it("retenção: desligada não apaga; a prévia bate com o expurgo", async () => {
    await addFact(db, A, { companyId: company, kind: "fact", key: "antigo", value: "v", sourceType: "manual" });
    await addFact(db, A, { companyId: company, kind: "fact", key: "novo", value: "v", sourceType: "manual" });
    await pg.query("update company_memory set updated_at = '2020-01-01' where key = 'antigo'");
    expect((await previewPurge(db, A, {})).total).toBe(0);
    expect((await previewPurge(db, A, { memory: 12 })).content.ids.memory).toHaveLength(1);
    const id = (await requestPurge(db, A, { memory: 12 }))!;
    const hash = (await pg.query<{ content_hash: string }>("select content_hash from approvals where id = $1", [id])).rows[0].content_hash;
    await asUser(pg, user, () => pg.query("select decide_approval($1,true,$2)", [id, hash]));
    expect((await executePurge(db, A, id, user))!.done).toEqual({ memory: 1 });
    expect((await pg.query("select key from company_memory")).rows).toEqual([{ key: "novo" }]);
    expect(PURGE_KIND).toBe("privacy.purge");
  });
});

describe("reuniões e diretor", () => {
  const TEXT = `[00:00:10] Carlos: Vou enviar o orçamento de 200 canecas
[00:01:00] Ana: A Marta vai confirmar o logotipo, ainda não sabemos a cor`;

  it("responsável só com evidência; nome inventado pela IA é descartado", async () => {
    const answer = { items: [
      { segment: 0, kind: "commitment", summary: "Enviar orçamento", responsible: "Roberto" },
      { segment: 1, kind: "pending", summary: "Confirmar logotipo", responsible: "Marta" }] };
    const ai = { provider: "openai", model: "m", apiKey: "k", limit: 1e9, used: async () => 0, record: async () => {},
      fetch: async () => Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }], usage: { total_tokens: 1 } }),
    } as unknown as AiDeps;
    const segments = [{ at: null, speaker: "Carlos", text: "Vou enviar o orçamento", unclear: false },
      { at: null, speaker: "Ana", text: "A Marta vai confirmar o logotipo", unclear: false }];
    const r = await extract(segments, today, ai);
    expect(r.source).toBe("ai");
    expect(r.facts.map((f) => f.responsible)).toEqual(["Carlos", "Marta"]);
  });

  it("tarefa com responsável da equipe, busca no resumo, briefing e revogação", async () => {
    const id = await createMeeting(db, A, { title: "R", heldOn: "2026-12-20", opportunityId: opp, basis: "transcript_provided",
      consentConfirmed: true, purpose: "p", retentionDays: 30, userId: user, transcript: TEXT });
    await extractFacts(db, A, id);
    const [first, second] = (await getMeeting(db, A, id))!.facts;
    expect(first.responsible).toBe("Carlos");
    expect((await buildBriefing(db, A, new Date("2026-12-26T12:00:00Z"))).plan.find((c) => c.key === `meeting:${id}`)?.title).toContain("revisão pendente");

    const decisions = [{ id: first.id, approve: true, task: true, assigneeId: crypto.randomUUID() }];
    await expect(applyReview(db, A, id, { decisions })).rejects.toThrow("Responsável");
    const ok = [{ id: first.id, approve: true, task: true, assigneeId: user, text: "Mandar proposta xilofone" }, { id: second.id, approve: false }];
    await applyReview(db, A, id, { decisions: ok, userId: user });
    await applyReview(db, A, id, { decisions: ok, userId: user });
    expect((await pg.query("select assignee_id from tasks where id = $1", [first.id])).rows).toEqual([{ assignee_id: user }]);
    const found = async () => (await pg.query("select 1 from meetings where id = $1 and search_text ilike '%xilofone%'", [id])).rows.length;
    expect(await found()).toBe(1);
    const plan = async () => (await buildBriefing(db, A, new Date("2026-12-26T12:00:00Z"))).plan.find((c) => c.key === `meeting:${id}`);
    expect((await plan())?.title).toContain("1 pendência");
    await pg.query("update tasks set done_at = now() where id = $1", [first.id]);
    expect(await plan()).toBeUndefined();
    await revoke(db, A, id);
    expect(await found()).toBe(0);
  });
});

describe("pendência sem e com tarefa", () => {
  it("aparece sem tarefa ou com tarefa aberta e some quando concluída", async () => {
    const id = await createMeeting(db, A, { title: "P", heldOn: "2026-12-22", opportunityId: opp, basis: "transcript_provided",
      consentConfirmed: true, purpose: "p", retentionDays: 30, userId: user, transcript: "Ana: ainda não sabemos o tamanho" });
    await extractFacts(db, A, id);
    const [fact] = (await getMeeting(db, A, id))!.facts;
    expect(fact.kind).toBe("pending");
    const plan = async () => (await buildBriefing(db, A, new Date("2026-12-26T12:00:00Z"))).plan.find((c) => c.key === `meeting:${id}`);
    await applyReview(db, A, id, { decisions: [{ id: fact.id, approve: true }] });
    expect(await plan()).toBeDefined();
    await pg.query("insert into tasks (id,workspace_id,title) values ($1,$2,'t')", [fact.id, A]);
    expect(await plan()).toBeDefined();
    await pg.query("update tasks set done_at = now() where id = $1", [fact.id]);
    expect(await plan()).toBeUndefined();
  });
});

describe("depoimentos e relatório", () => {
  let feedback: string, testimonial: string, page: string;
  const consent = { name: "Joana P.", consent: "Autorizou por e-mail em 20/12", confirmed: true };

  beforeAll(async () => {
    const made = await addFeedback(db, A, user, { source: "email", received_on: "2026-12-20", rating: 5, body: "Adorei as canecas, ficaram lindas", email: "joana@cliente.invalid", product_id: product }, "manual", today);
    feedback = (made as { id: string }).id;
    page = await one("insert into landing_pages (workspace_id,slug,title) values ($1,'natal','Natal') returning id", [A]);
  });

  it("exige consentimento, trecho literal e sem dado pessoal", async () => {
    expect(await authorizeTestimonial(db, A, user, feedback, { ...consent, quote: "Adorei as canecas", confirmed: false })).toHaveProperty("error");
    expect(await authorizeTestimonial(db, A, user, feedback, { ...consent, quote: "O melhor do Brasil" })).toHaveProperty("error");
    expect(await authorizeTestimonial(db, B, user, feedback, { ...consent, quote: "Adorei as canecas" })).toHaveProperty("error");
    expect(await authorizeTestimonial(db, A, user, feedback, { ...consent, quote: "Adorei as canecas" })).toEqual({ ok: true });
    testimonial = (await publicTestimonials(db, A))![0].id;
    expect(await publicTestimonials(db, B, [testimonial])).toEqual([]);
  });

  it("a página guarda só o id e a revogação vale sem republicar", async () => {
    const row = (await pg.query("select * from landing_pages where id = $1", [page])).rows[0] as never;
    const version = (await saveDraft(db, A, row, { title: "Natal", testimonial_ids: [testimonial] }))!;
    await approveVersion(db, A, page, version, user);
    await publish(db, A, page, version);
    const shown = async () => publicTestimonials(db, A, (await liveLanding(db, A, "natal"))!.content.testimonial_ids);
    expect(await shown()).toEqual([{ id: testimonial, quote: "Adorei as canecas", name: "Joana P." }]);
    expect(JSON.stringify((await pg.query("select content from landing_page_versions where id = $1", [version])).rows)).not.toContain("Adorei");
    expect(await revokeTestimonials(db, A, [feedback])).toBe(true);
    expect(await shown()).toEqual([]);
  });

  it("revogação vale também na variante B de um teste em andamento", async () => {
    expect(await authorizeTestimonial(db, A, user, feedback, { ...consent, quote: "ficaram lindas" })).toEqual({ ok: true });
    const id = (await publicTestimonials(db, A))![0].id;
    const row = (await pg.query("select * from landing_pages where id = $1", [page])).rows[0] as never;
    const b = (await saveDraft(db, A, row, { title: "Natal B", testimonial_ids: [id] }))!;
    await approveVersion(db, A, page, b, user);
    await startExperiment(db, A, page, { versionB: b, hypothesis: "depoimento ajuda a converter", minSample: 50, minDays: 1, maxDays: 30 });
    let seen: string[] = [];
    for (let i = 0; i < 60 && !seen.length; i++) {
      const live = (await liveLanding(db, A, "natal", crypto.randomUUID()))!;
      if (live.variant === "b") seen = live.content.testimonial_ids;
    }
    expect(await publicTestimonials(db, A, seen)).toHaveLength(1);
    await revokeTestimonials(db, A, [feedback]);
    expect(await publicTestimonials(db, A, seen)).toEqual([]);
  });

  it("relatório por produto e marketing só com agregados", async () => {
    const r = (await feedbackReport(db, A, "2026-01-01"))!;
    expect(r.products[0]).toMatchObject({ product: "Caneca", total: 1, average: 5, rated: 1 });
    expect(r.marketing.strengths).toEqual([{ category: "praise", count: 1 }]);
    expect(JSON.stringify(r)).not.toContain("Adorei");
  });

  it("apagar o conteúdo ou anonimizar tira o depoimento e ele entra na exportação", async () => {
    await authorizeTestimonial(db, A, user, feedback, { ...consent, quote: "Adorei as canecas" });
    expect(JSON.stringify(await exportSubject(db, A, contact))).toContain("feedbackTestimonials");
    await anonymizeSubject(db, A, contact);
    expect(await publicTestimonials(db, A)).toEqual([]);
    expect((await pg.query("select quote, display_name from feedback_testimonials")).rows.every((r) => (r as { display_name: string }).display_name === "")).toBe(true);
    await removeContent(db, A, [feedback]);
  });

  it("sem a 0057 o restante continua funcionando", async () => {
    await pg.exec("drop table feedback_testimonials");
    expect(await publicTestimonials(db, A)).toBeNull();
    const made = await addFeedback(db, A, user, { source: "phone", received_on: "2026-12-21", body: "Gostei do atendimento" }, "manual", today);
    const id = (made as { id: string }).id;
    expect(await authorizeTestimonial(db, A, user, id, { ...consent, quote: "Gostei" })).toMatchObject({ error: expect.stringContaining("0057") });
    await removeContent(db, A, [id]);
    const other = await one("insert into contacts (workspace_id,name,source) values ($1,'Pedro Nunes','t') returning id", [A]);
    await anonymizeSubject(db, A, other);
  });
});
