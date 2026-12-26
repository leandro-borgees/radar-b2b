/** Seção 12: descoberta de parceiros, ruído do PNCP, janela da varredura, retenção com tarefa e envio único. IA e HTTP simulados. */
import { describe, expect, it, vi } from "vitest";
import type { SearchDeps } from "@/modules/intel/web-search";
import { discoverPartners } from "@/modules/partnerships/discovery";
import { BY_CNAE, originStats, REVIEW_PREFIX } from "@/modules/partnerships/rules";
import { startReactivation } from "@/modules/reactivation/automation";
import { closeTasks, createTasks, dueActions, enrollDue } from "@/modules/retention/followup";
import { lossReview, type Lost } from "@/modules/retention/rules";
import { DEFAULT_TERMS, matchTerm } from "@/modules/tenders/rules";
import { extrasWindow, markExtrasDone } from "@/modules/tenders/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const url = "https://exemplo.com.br/agencias";
const search = (items: unknown[]): SearchDeps => ({
  provider: "anthropic", model: "claude-sonnet-5-6", limit: 200_000, used: async () => 0, record: vi.fn(async () => {}),
  claude: { beta: { messages: { stream: () => ({ finalMessage: async () => ({
    stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 10, server_tool_use: { web_search_requests: 1 } },
    content: [
      { type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", url, title: "Lista", page_age: null }] },
      { type: "text", text: JSON.stringify({ items }) },
    ],
  }) as never }) } } },
});

describe("parceiros pela pesquisa", () => {
  it("grava só o que tem fonte confirmada, a conferir, sem repetir nem tocar em conta protegida", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "disc", "sales");
    const db = pgClient(pg);
    await pg.query("insert into protected_accounts (workspace_id,company_name,active) values ($1,'Agência Vedada',true)", [ws]);
    const items = [
      { name: "Agência Nova", city: "São Paulo", sourceUrl: url, evidence: "faz ações promocionais" },
      { name: "Outra Agência", sourceUrl: url, evidence: "mesma página" },
      { name: "Inventada", sourceUrl: "https://naoexiste.com/x", evidence: "sem fonte" },
      { name: "Agência Vedada", sourceUrl: url, evidence: "protegida" },
    ];
    const target = { kind: "advertising" as const, what: "agências", place: "Zona Leste" };
    const first = await discoverPartners({ db, workspaceId: ws, search: search(items) }, target);
    expect(first).toMatchObject({ created: 2, dropped: 1, blocked: 1 });
    expect(await discoverPartners({ db, workspaceId: ws, search: search(items) }, target)).toMatchObject({ created: 0, duplicates: 2 });
    const rows = (await pg.query<{ evidence: string; evidence_url: string; status: string; history: unknown; id: string }>(
      "select id,evidence,evidence_url,status,recurring,history from partnerships")).rows;
    expect(rows.every((r) => r.evidence.startsWith(REVIEW_PREFIX) && r.evidence_url === url && r.status === "prospect")).toBe(true);
    expect(originStats(rows as never, [{ partnership_id: rows[0].id, won: true }]))
      .toEqual([{ origin: "web", total: 2, active: 0, recurring: 0, referrals: 1, won: 1 }]);
  });
  it("usa só prefixos CNAE de dígitos", () => expect(BY_CNAE.every(([p, , d]) => /^\d{2,7}$/.test(p) && d)).toBe(true));
});

describe("ruído do PNCP", () => {
  it("kit e agenda só com contexto de brinde", () => {
    for (const no of ["Kit de reagentes para laboratório", "Aquisição de kits cirúrgicos", "Ações da Agenda 2030", "Agenda de eventos culturais", "Gestão da agenda médica"])
      expect(matchTerm(no, DEFAULT_TERMS), no).toBeNull();
    for (const yes of ["Aquisição de kit escolar", "Kits de boas-vindas", "Brindes: kits", "Confecção de agendas", "Agenda, tipo anual", "Agendas personalizadas 2027"])
      expect(matchTerm(yes, DEFAULT_TERMS), yes).not.toBeNull();
    expect(matchTerm("Kit de reagentes e canetas", DEFAULT_TERMS)).toBe("caneta");
  });
  it("retoma os dias perdidos, no máximo uma semana", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "cur", "sales");
    const db = pgClient(pg);
    expect(await extrasWindow(db, ws, "2026-12-25")).toEqual({ from: "2026-12-25", to: "2026-12-25" });
    await markExtrasDone(db, ws, "2026-12-22");
    expect(await extrasWindow(db, ws, "2026-12-25")).toEqual({ from: "2026-12-23", to: "2026-12-25" });
    await markExtrasDone(db, ws, "2026-11-01");
    expect(await extrasWindow(db, ws, "2026-12-25")).toEqual({ from: "2026-12-19", to: "2026-12-25" });
  });
});

describe("retenção integrada", () => {
  it("uma tarefa e um envio por ocasião; encerrar a ação para a sequência", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "ret", "sales");
    const db = pgClient(pg);
    const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql, p)).rows[0].id;
    const company = await one("insert into companies (workspace_id,name) values ($1,'Cliente') returning id", [ws]);
    const contact = await one("insert into contacts (workspace_id,company_id,name,phone,whatsapp_permission,source) values ($1,$2,'Ana','5511999990000','marketing','teste') returning id", [ws, company]);
    const template = await one(`insert into message_templates (workspace_id,name,kind,category,language,body,internal_approved_at,provider_status)
      values ($1,'reativ','provider_template','marketing','pt_BR','Olá {{1}}',now(),'APPROVED') returning id`, [ws]);
    await pg.query("insert into automations (workspace_id,kind,enabled,template_id,delay_hours) values ($1,'reactivation',true,$2,24)", [ws, template]);
    const action = await one(`insert into retention_actions (workspace_id,company_id,kind,due_on,title,basis,dedupe_key)
      values ($1,$2,'repurchase','2026-12-20','Recompra: caneca','2 compras',$3) returning id`, [ws, company, `repurchase:${company}:2026-06-01`]);
    const today = "2026-12-26";
    const due = await dueActions(db, ws, today);
    expect(await createTasks(db, ws, due)).toBe(1);
    expect(await createTasks(db, ws, due)).toBe(0);
    expect(await enrollDue(db, ws, due, today)).toBe(1);
    expect(await enrollDue(db, ws, due, today)).toBe(0);
    expect(await startReactivation(db, ws, contact, "outra-chave")).toMatchObject({ started: false });
    await pg.query("update retention_actions set status='done' where id=$1", [action]);
    expect(await closeTasks(db, ws)).toBe(1);
    expect((await pg.query("select status from sequences")).rows).toEqual([{ status: "stopped" }]);
  });
  it("revisa as perdidas por motivo", () => {
    const lost = (reason: string): Lost => ({ opportunityId: "o", companyId: null, title: "t", reason, lostOn: "2026-12-01", desiredDelivery: null, newSignal: null });
    expect(lossReview([lost("Preço"), lost("Preço"), lost("mudou o diretor")]))
      .toMatchObject([{ reason: "Preço", count: 2, manual: false }, { reason: "mudou o diretor", manual: true }]);
  });
});
