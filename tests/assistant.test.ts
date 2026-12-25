import { describe, expect, it } from "vitest";
import type { AiDeps } from "@/modules/ai/client";
import type { AgentHandler } from "@/modules/agents/types";
import { collectFacts } from "@/modules/assistant/facts";
import { companyQuery, parseIntent, parseList, parseWeights, percentToBps, DEFAULT_WEIGHTS } from "@/modules/assistant/rules";
import { answer, confirmProposal } from "@/modules/assistant/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

describe("parser de intenção", () => {
  it("reconhece os três pedidos da lista fechada", () => {
    expect(parseIntent("Crie uma tarefa para ligar para a Acme amanhã.")).toEqual({ type: "create_task", title: "ligar para a Acme amanhã", due: "tomorrow" });
    expect(parseIntent("lembre-me de enviar o catálogo")).toEqual({ type: "create_task", title: "enviar o catálogo", due: null });
    expect(parseIntent("Cadastre a empresa Casa em Festa")).toEqual({ type: "register_company", name: "Casa em Festa", city: null });
    expect(parseIntent("registrar empresa Acme, em Santos")).toEqual({ type: "register_company", name: "Acme", city: "Santos" });
    expect(parseIntent("Rode o plano do dia")).toEqual({ type: "run_agent", agent: "director" });
    expect(parseIntent("executar o agente de qualidade")).toEqual({ type: "run_agent", agent: "quality" });
  });
  it("pergunta, pedido externo ou desconhecido não vira ação", () => {
    for (const t of ["Quais tarefas estão vencidas?", "envie um e-mail para a Acme", "apague todas as empresas",
      "rode o foguete", "como criar tarefa", "crie uma tarefa x", "Crie tarefas para ligar"]) expect(parseIntent(t)).toBeNull();
  });
  it("não come letras do título", () => {
    expect(parseIntent("criar tarefa depois da feira")).toEqual({ type: "create_task", title: "depois da feira", due: null });
  });
  it("extrai o nome de empresa citado", () => {
    expect(companyQuery("O que sabemos da empresa Acme Brindes?")).toEqual({ names: ["Acme Brindes", "Acme"], quoted: false });
    expect(companyQuery('tem algo sobre "Padaria Sol"?')).toEqual({ names: ["Padaria Sol"], quoted: true });
    expect(companyQuery("Qual cliente devo ligar hoje?")).toBeNull();
    expect(companyQuery("o que está atrasado?")).toBeNull();
  });
});

describe("configurações", () => {
  it("pesos inteiros que somam 100", () => {
    expect(parseWeights(DEFAULT_WEIGHTS)).toEqual({ weights: DEFAULT_WEIGHTS });
    expect(parseWeights({ ...DEFAULT_WEIGHTS, region: 6 })).toHaveProperty("error");
    for (const bad of ["", "-5", "2.5", "abc", "101"]) expect(parseWeights({ ...DEFAULT_WEIGHTS, intent: bad })).toHaveProperty("error");
  });
  it("listas e margem", () => {
    expect(parseList("Varejo, varejo;\n Saúde ,")).toEqual(["Varejo", "Saúde"]);
    expect([percentToBps("12,5"), percentToBps(""), percentToBps("101"), percentToBps("x")]).toEqual([1250, null, undefined, undefined]);
  });
});

const noAi = { limit: 0, fetch, used: async () => 0, record: async () => {} } as AiDeps;

describe("resposta com IA", () => {
  const facts = [{ ref: "F1", text: "Sinais novos: 2", href: "/sinais" }, { ref: "F2", text: "Empresas: 0", href: "/empresas" }];
  const ai = (text: string): AiDeps => ({
    ...noAi, limit: 100000, apiKey: "k", model: "m", provider: "openai",
    fetch: (async () => Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] })) as typeof fetch,
  });
  it("cita só fontes que existem", async () => {
    const reply = await answer(ai(JSON.stringify({ answer: "Há 2 sinais.", used: ["F1", "F99"] })), "sinais?", facts);
    expect(reply.body).toBe("Há 2 sinais.");
    expect(reply.sources.map((s) => s.cited)).toEqual([true, false]);
  });
  it("resposta malformada cai nas regras", async () => {
    const reply = await answer(ai("isto não é JSON"), "sinais?", facts);
    expect(reply.body).toMatch(/Falha na IA/);
    expect(reply.sources).toHaveLength(2);
  });
});

describe("Radar IA sobre o banco", () => {
  it("fatos ficam na operação; sem chave responde por regras; proposta executa uma vez", async () => {
    const pg = await freshDb();
    const db = pgClient(pg);
    const a = await seedWorkspace(pg, "radar-a");
    const b = await seedWorkspace(pg, "radar-b");
    await pg.query("insert into companies (workspace_id, name, city) values ($1,'Acme A','Santos'), ($2,'Acme B','Santos')", [a.ws, b.ws]);
    const ws = { id: a.ws, timezone: "America/Sao_Paulo" };

    const facts = await collectFacts(db, ws, "o que sabemos da empresa Acme?");
    expect(facts.some((f) => f.text.includes("Acme A"))).toBe(true);
    expect(facts.some((f) => f.text.includes("Acme B"))).toBe(false);
    expect((await collectFacts(db, ws, "empresa Acme e quando ligar")).some((f) => f.text.includes("Acme A"))).toBe(true);
    expect((await collectFacts(db, ws, "empresa Zeta e quando ligar")).some((f) => f.text.startsWith("Nenhuma"))).toBe(false);
    const reply = await answer(noAi, "resumo", facts);
    expect(reply.body).toMatch(/não está configurada/);
    expect(reply.sources).toHaveLength(facts.length);

    const message = async (proposal: unknown) => (await pg.query<{ id: string }>(
      "insert into assistant_messages (workspace_id, user_id, role, body, sources) values ($1,$2,'assistant','x',$3) returning id",
      [a.ws, a.user, JSON.stringify([{ proposal }])])).rows[0].id;
    const handlers: AgentHandler[] = [{ agent: "director", kind: "director.plan", title: "Plano do dia", standalone: true, run: async () => ({ summary: "" }) }];
    const deps = { db, admin: db, workspace: ws, userId: a.user, handlers, canRunAgents: true };

    const id = await message({ type: "create_task", title: "Ligar para a Acme", due: "today" });
    expect(await confirmProposal({ ...deps, userId: b.user }, id)).toHaveProperty("error");
    expect(await confirmProposal(deps, id)).toHaveProperty("ok");
    expect(await confirmProposal(deps, id)).toHaveProperty("error");
    expect((await pg.query("select 1 from tasks where workspace_id = $1", [a.ws])).rows).toHaveLength(1);

    const run = await message({ type: "run_agent", agent: "director" });
    // Vendas não dispara agente: pedido direto liberaria escrita com o agente desligado.
    expect(await confirmProposal({ ...deps, canRunAgents: false }, run)).toHaveProperty("error");
    expect((await pg.query("select 1 from agent_tasks where workspace_id = $1", [a.ws])).rows).toHaveLength(0);
    expect(await confirmProposal(deps, run)).toHaveProperty("ok");
    expect(await confirmProposal(deps, await message({ type: "run_agent", agent: "market" }))).toHaveProperty("error");
    expect(await confirmProposal(deps, await message({ type: "delete_all" }))).toHaveProperty("error");
    await pg.close();
  }, 60_000);
});
