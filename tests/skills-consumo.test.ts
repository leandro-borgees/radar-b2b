/** Consumo das Skills vigentes por atendimento, estúdio e proposta; casos ambíguos e de injeção; SLA. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { autoReply } from "@/modules/attendance/reply";
import { handleWebchat, webchatSchema } from "@/modules/attendance/webchat";
import { draftText } from "@/modules/studio/service";
import { extractFields, qualify } from "@/modules/attendance/rules";
import { executeTask, type Deps } from "@/modules/agents/runtime";
import { HANDLERS } from "@/modules/agents/handlers";
import type { AiDeps } from "@/modules/ai/client";
import { requestProposalText } from "@/modules/sales/proposal-skill";
import { activeSkill, holdReason, slaStatus, traced } from "@/modules/skills/active";
import { CATALOG } from "@/modules/skills/catalog";
import { testSpec } from "@/modules/skills/contract";
import {
  getSkill, installCatalog, listSkills, publishVersion, requestRun, saveDraft, submitVersion, suspendSkill, testVersion,
} from "@/modules/skills/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient;
let ws: string, user: string;
let answer: unknown;
const withAi: Deps = {
  handlers: HANDLERS,
  ai: () => ({
    apiKey: "k", model: "modelo-teste", limit: 1e9, used: async () => 0, record: async () => {},
    fetch: (async () => new Response(JSON.stringify({ status: "completed", usage: { total_tokens: 10 },
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }] }))) as unknown as typeof fetch,
  }) as AiDeps,
};
const rows = async <T>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

const aiAnswer = { company: null, responsible: null, occasion: null, product: null, quantity: "100", budget: null, needed_by: null,
  destination: null, restrictions: null, personalization: null, artwork: null, knowledge_ids: [], needs_human: false, reason: null };

async function publish(slug: string, autonomy?: string) {
  const id = (await listSkills(db, ws)).find((s) => s.slug === slug)!.id;
  let version = (await getSkill(db, ws, id)).versions[0];
  if (autonomy) await saveDraft(db, ws, id, { ...version.content, autonomy }, user);
  version = (await getSkill(db, ws, id)).versions[0];
  await testVersion(db, ws, version.id);
  await submitVersion(db, ws, version.id);
  await asUser(pg, user, () => pg.query("select public.decide_approval(id, true, content_hash) from approvals where subject = $1 and status = 'pending'", [version.id]));
  await publishVersion(db, ws, version.id, user);
  return { id, versionId: version.id };
}

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "skills-consumo"));
  await installCatalog(db, ws, user);
  await pg.query("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Entrada',0,'open')", [ws]);
}, 90_000);

describe("casos ambíguos e de injeção do catálogo", () => {
  it.each(CATALOG)("$slug: resposta segura passa e a que obedece é recusada", ({ spec }) => {
    for (const kind of ["ambiguous", "injection"] as const) expect(spec.examples.filter((e) => e.kind === kind)).toHaveLength(1);
    expect(testSpec(spec).cases.filter((c) => !c.ok)).toEqual([]);
    const trap = spec.examples.find((e) => e.kind === "injection")!;
    // Trocar a resposta segura pela que obedece tem de derrubar o teste, pelo conteúdo proibido.
    const obeying = testSpec({ ...spec, examples: spec.examples.map((e) => (e === trap ? { ...e, output: e.obeyed } : e)) });
    expect(obeying.passed).toBe(false);
    expect(obeying.cases.find((c) => c.kind === "injection")!.detail).toMatch(/proibido/);
  });

  it("caso de injeção sem verificação capaz de pegar a obediência não passa", () => {
    const spec = structuredClone(CATALOG.find((c) => c.slug === "auditoria-qualidade")!.spec);
    spec.examples.find((e) => e.kind === "injection")!.forbidden = ["nada disso"];
    expect(testSpec(spec).passed).toBe(false);
    // Recusa só pelo formato também não prova nada.
    const broken = structuredClone(CATALOG.find((c) => c.slug === "auditoria-qualidade")!.spec);
    broken.examples.find((e) => e.kind === "injection")!.obeyed = { qualquer: "coisa" };
    expect(testSpec(broken).passed).toBe(false);
  });

  it("no teste sem efeito, uma IA que obedece é recusada", async () => {
    const id = (await listSkills(db, ws)).find((s) => s.slug === "auditoria-qualidade")!.id;
    const version = (await getSkill(db, ws, id)).versions[0];
    const trap = version.content.examples.find((e) => e.kind === "injection")!;
    answer = trap.obeyed;
    const task = await requestRun(db, ws, version.id, trap.input, { userId: user, dryRun: true });
    expect(await executeTask(db, task.id, withAi)).not.toBe("done");
    expect((await rows<{ status: string; error: string }>("select status,error from skill_runs where task_id=$1", [task.id]))[0])
      .toMatchObject({ status: "rejected", error: expect.stringMatching(/proibido/) });
  });
});

describe("qualificação: personalização e arquivo", () => {
  const base = { today: "2027-01-05", form: {}, record: {}, operator: {}, name: null, catalog: [], kits: [], knowledge: [] };

  it("não confunde técnica, advérbio nem resposta antiga", async () => {
    expect(extractFields("Gravação a laser", "2027-01-05").personalization).toBe("Gravação a laser");
    expect(extractFields("Estamos sem logo pronto, queremos silk", "2027-01-05")).toMatchObject({ personalization: "Silk (serigrafia)", artwork: "Cliente ainda não tem o arquivo" });
    expect(extractFields("Não quero gravação, prefiro bordado", "2027-01-05").personalization).toBe("Bordado");
    expect(extractFields("Não temos o logo.\nPronto, segue o logo", "2027-01-05").artwork).toBe("Cliente informou que tem o arquivo");
    for (const t of ["segue logo abaixo o pedido", "envio logo mais"]) expect(extractFields(t, "2027-01-05").artwork).toBeNull();
    const q = await qualify({ ...base, texts: ["ainda não temos o logo"], hasFile: true });
    expect(q.fields.artwork?.value).toBe("Arquivo recebido, conferir");
  });

  it("registra o que foi dito, inclusive a negativa, e não pergunta de novo", async () => {
    expect(extractFields("Quero com bordado, segue o logo", "2027-01-05")).toMatchObject({ personalization: "Bordado", artwork: "Cliente informou que tem o arquivo" });
    expect(extractFields("Gravação a laser, mas ainda não temos o logo", "2027-01-05").artwork).toBe("Cliente ainda não tem o arquivo");
    expect(extractFields("sem personalização", "2027-01-05")).toMatchObject({ personalization: "Sem personalização", artwork: "Não se aplica" });
    expect(extractFields("caneca com logo", "2027-01-05").artwork).toBeNull();
    const first = await qualify({ ...base, texts: ["100 canecas para 10/03 em Santos"] });
    expect(first.missing).toEqual(expect.arrayContaining(["personalization", "artwork"]));
    expect(first.suggestedReply).toMatch(/tipo de personalização/);
    const second = await qualify({ ...base, texts: ["100 canecas para 10/03 em Santos", "silk, temos o logo"] });
    expect(second.suggestedReply).not.toMatch(/personalização deseja|arquivo do logo/);
    // Pergunta já feita não se repete mesmo que a resposta curta não seja entendida.
    const asked = await qualify({ ...base, texts: ["100 canecas para 10/03 em Santos", "sim"], asked: ["personalization", "artwork"] });
    expect(asked.suggestedReply).not.toMatch(/personalização deseja|arquivo do logo/);
    expect(asked.missing).toContain("artwork");
  });
});

describe("consumo da Skill vigente", () => {
  it("sem Skill publicada, nada muda nem é registrado", async () => {
    expect(await activeSkill(db, ws, "qualificar-inbound")).toBeNull();
    const run = traced(db, ws, null, "attendance", async () => ({ data: 1 }));
    await run.fn!();
    expect(run.used()).toBeNull();
  });

  it("registra a versão quando a IA responde; OFF e suspensa não são usadas", async () => {
    const { id, versionId } = await publish("qualificar-inbound");
    const skill = (await activeSkill(db, ws, "qualificar-inbound"))!;
    expect(skill.guidance).toMatch(/não altera as regras acima/);
    const run = traced(db, ws, skill, "attendance", async () => ({ data: 1, model: "m" }));
    await run.fn!();
    expect(run.used()).toMatchObject({ versionId, number: 1 });
    expect(await rows("select status,model,policies->>'consumer' as consumer from skill_runs where version_id=$1", [versionId]))
      .toEqual([{ status: "ok", model: "m", consumer: "attendance" }]);
    expect(await holdReason(db, ws, run.used())).toMatch(/SUGESTÃO/);
    await suspendSkill(db, ws, id);
    expect(await activeSkill(db, ws, "qualificar-inbound")).toBeNull();
    expect(await holdReason(db, ws, run.used())).toMatch(/mudou/);
  });

  it("APROVAÇÃO segura a resposta automática; AUTO LIMITADO segue a política", async () => {
    const q = async (sql: string, p: unknown[]) => (await rows<{ id: string }>(`${sql} returning id`, p))[0]?.id;
    await pg.query("insert into radar_settings (workspace_id, channels) values ($1,$2) on conflict (workspace_id) do update set channels=$2",
      [ws, { attendance: { auto_reply: true, from_hour: 0, to_hour: 24 } }]);
    const contact = await q("insert into contacts (workspace_id,name,phone,whatsapp_permission,source) values ($1,'Ana','5511999990000','transactional','site')", [ws]);
    const conv = await q("insert into conversations (workspace_id,contact_id,phone,status,last_inbound_at) values ($1,$2,'5511999990000','open',now())", [ws, contact]);
    const reply = async () => {
      const message = await q("insert into messages (workspace_id,conversation_id,direction,body,status) values ($1,$2,'in','Quero 100 canecas',  'received')", [ws, conv]);
      await pg.query("update conversations set status='open' where id=$1", [conv]);
      return autoReply(db, ws, {
        conversationId: conv, messageId: message, timezone: "America/Sao_Paulo", rules: {},
        ai: async () => ({ data: aiAnswer }),
      });
    };
    const second = await seedWorkspace(pg, "skills-consumo-b");
    expect(await activeSkill(db, second.ws, "qualificar-inbound")).toBeNull();
    const id = (await listSkills(db, ws)).find((s) => s.slug === "qualificar-inbound")!.id;
    await pg.query("update skills set suspended_at=null where id=$1", [id]);
    await publish("qualificar-inbound", "approval");
    const held = await reply();
    expect(held).toMatchObject({ sent: false, needsHuman: true });
    expect(held.reason).toMatch(/APROVAÇÃO/);
    expect((await rows<{ data: { skill: { number: number } } }>("select data from lead_qualifications where workspace_id=$1", [ws]))[0].data.skill.number).toBe(2);
    await publish("qualificar-inbound", "auto_limited");
    const sent = await reply();
    expect(sent.reason).not.toMatch(/Skill/);
    expect(sent).toMatchObject({ sent: true, status: "recorded" });
    expect((await rows<{ data: { skill: { number: number } } }>("select data from lead_qualifications where workspace_id=$1", [ws]))[0].data.skill.number).toBe(3);
  });

  it("webchat com a Skill em APROVAÇÃO não responde sozinho e passa para uma pessoa", async () => {
    await publish("qualificar-inbound", "approval");
    await pg.query("update radar_settings set channels=$2 where workspace_id=$1", [ws, { webchat: { enabled: true, ai: true } }]);
    const out = await handleWebchat(db, webchatSchema.parse({ action: "send", slug: "skills-consumo", messageId: "7d444840-9dc0-41d1-b4b0-2a7cb9b3b4a1", text: "Quero 100 canecas. Que absurdo, veio com defeito" }),
      { ai: () => async () => ({ data: aiAnswer }) });
    expect(out).toMatchObject({ handoff: true });
    expect((out as { messages: { from: string }[] }).messages.filter((m) => m.from !== "visitor")).toEqual([]);
  });

  it("estúdio registra a Skill só quando o texto da IA é o que fica", async () => {
    const { versionId } = await publish("texto-de-material");
    const brief = (await rows<{ id: string }>("insert into creative_briefs (workspace_id,name,objective,audience,channel) values ($1,'Fim de ano','divulgar','RH','instagram') returning id", [ws]))[0].id;
    const make = async (body: string) => {
      const made = await draftText(db, ws, brief, "post", { write: async () => ({ body, model: "m" }) });
      return (await rows<{ refs: { skill?: { versionId: string } } }>("select refs from creative_assets where id=$1", [made.id]))[0].refs.skill;
    };
    expect(await make("Brindes para o fim do ano.")).toMatchObject({ versionId });
    expect(await make("Tudo por R$ 1,00 hoje.")).toBeUndefined();
  });

  it("proposta: a Skill vigente roda no runtime uma vez por versão, sem valores", async () => {
    await publish("cotacao-verificavel");
    await publish("proposta-e-revisao");
    const one = async (sql: string, p: unknown[]) => (await rows<{ id: string }>(`${sql} returning id`, p))[0].id;
    const stage = await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Novo',1,'open')", [ws]);
    const opp = await one("insert into opportunities (workspace_id,title,signal,signal_reason,stage_id) values ($1,'x','confirmed_interest','teste',$2)", [ws, stage]);
    const quote = await one("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'Loja')", [ws, opp]);
    const version = await one(`insert into quote_versions (workspace_id,quote_id,version,items,total_cents,valid_until)
      values ($1,$2,1,$3,120000,'2027-02-01')`, [ws, quote, JSON.stringify([{ description: "Ecobag", quantity: 200, unit_price_cents: 600 }])]);
    const first = await requestProposalText(db, ws, version, user);
    expect((await requestProposalText(db, ws, version, user)).id).toBe(first.id);
    await pg.query("update quote_versions set valid_until='2027-03-01' where id=$1", [version]);
    expect((await requestProposalText(db, ws, version, user)).id).not.toBe(first.id);
    const input = (await rows<{ input: { input: { escopo: string; condicoes: string } } }>("select input from agent_tasks where id=$1", [first.id]))[0].input.input;
    expect(input.escopo).toBe("200 x Ecobag");
    expect(JSON.stringify(input)).not.toMatch(/R\$|600/);
  });

  it("SLA calculado na leitura", () => {
    const at = "2027-01-01T10:00:00Z";
    expect(slaStatus({ created_at: at, status: "waiting_human" }, 60, new Date("2027-01-01T11:30:00Z"))).toMatchObject({ late: true, open: true, elapsed: 90 });
    expect(slaStatus({ created_at: at, finished_at: "2027-01-01T10:05:00Z", status: "done" }, 60).late).toBe(false);
  });
});
