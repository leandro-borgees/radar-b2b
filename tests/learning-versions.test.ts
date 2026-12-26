import { describe, expect, it } from "vitest";
import { answer } from "@/modules/assistant/service";
import { runTask, type AiDeps } from "@/modules/ai/client";
import { AI_SYSTEM, qualify } from "@/modules/attendance/rules";
import { summarizeTender } from "@/modules/tenders/summary";
import { loadFacts } from "@/modules/learning/data";
import { diffText } from "@/modules/learning/diff";
import { group, suggest, type Fact } from "@/modules/learning/stats";
import { decideChange, restoreVersion, versions, type ChangeRow } from "@/modules/learning/suggestions";
import { PROMPTS, promptGuidance, readText, saveDraft } from "@/modules/learning/texts";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const fact = (i: number, over: Partial<Fact>) => ({ id: String(i), won: false, segment: null, ...over }) as Fact;

describe("dado ausente", () => {
  it("vira grupo à parte, com contagens, e nunca gera sugestão", () => {
    const facts = Array.from({ length: 80 }, (_, i) => fact(i, i < 40 ? { segment: null, won: i < 35 } : { segment: "Outros" }));
    const r = group(facts, (f) => f.segment);
    expect(r.rows.map((m) => m.key)).toEqual(["Outros"]);
    expect(r.absent).toMatchObject({ n: 40, won: 35, winRate: 35 / 40 });
    expect(suggest(facts, { segments: [] }).filter((p) => p.area === "icp")).toEqual([]);
    expect(group([], (f) => f.segment).absent).toBeNull();
  });
});

describe("canal de contato", () => {
  it("primeiro contato real até o corte; simulação e rascunho não contam", async () => {
    const pg = await freshDb();
    const db = pgClient(pg);
    const { ws } = await seedWorkspace(pg, "canal");
    const insert = async (table: string, row: object) => {
      const r = await db.from(table).insert({ workspace_id: ws, ...row }).select("id").single();
      if (r.error) throw new Error(r.error.message);
      return r.data!.id as string;
    };
    const stage = await insert("funnel_stages", { name: "Entrada", position: 1 });
    const opp = (title: string) => insert("opportunities", { stage_id: stage, title, signal_reason: "t", created_at: "2026-03-02T12:00:00Z" });
    const out = (id: string, channel: string, status: string, at: string) =>
      insert("outreach_messages", { opportunity_id: id, channel, status, body: "x", created_at: at, occurred_at: at });
    const [first, fake, late, web] = [await opp("a"), await opp("b"), await opp("c"), await opp("d")];
    await out(first, "call", "done_manual", "2026-03-05T12:00:00Z");
    await out(first, "email", "sent", "2026-03-04T12:00:00Z");
    await out(fake, "email", "simulated", "2026-03-04T12:00:00Z");
    await out(fake, "email", "draft", "2026-03-04T12:00:00Z");
    await out(late, "linkedin", "done_manual", "2026-05-04T12:00:00Z");
    const conv = await insert("conversations", { phone: "web:1", opportunity_id: web });
    await insert("messages", { conversation_id: conv, direction: "in", status: "received", body: "oi", created_at: "2026-03-06T12:00:00Z" });
    const facts = await loadFacts(db, ws, { from: "2026-03-01", to: "2026-03-31", timezone: "America/Sao_Paulo" });
    const channel = Object.fromEntries(facts.map((f) => [f.id, f.channel]));
    expect(channel).toEqual({ [first]: "E-mail", [fake]: null, [late]: null, [web]: "Chat do site" });
  });
});

describe("versões das orientações de prompt", () => {
  const ai = (seen: string[]): AiDeps => ({
    apiKey: "k", model: "m", limit: 1e9, used: async () => 0, record: async () => {},
    fetch: (async (_url: unknown, init: { body: string }) => {
      seen.push(JSON.parse(init.body).instructions);
      return new Response("{}", { status: 500 });
    }) as typeof fetch,
  });

  it("rascunho não vale; aplicado entra depois das regras fixas; restaurar volta ao original", async () => {
    const pg = await freshDb();
    const db = pgClient(pg);
    const { ws, user } = await seedWorkspace(pg, "prompt");
    await db.from("radar_settings").insert({ workspace_id: ws, channels: { email: { mode: "off" } } });
    expect(Object.keys(PROMPTS)).toEqual(expect.arrayContaining(["assistant", "tasks", "attendance", "cadence", "tenders",
      "sources", "signals", "partners", "plan"]));

    const send = async () => {
      const seen: string[] = [], guidance = await promptGuidance(db, ws, "tasks");
      await runTask(ai(seen), "draft", "pedido", [], "", guidance);
      await answer(ai(seen), "pergunta", [], await promptGuidance(db, ws, "assistant"));
      return seen;
    };
    const plain = await send();
    const id = await saveDraft(db, ws, "prompt:tasks", "Seja direto.", "teste", "dono");
    expect(await send()).toEqual(plain);
    await decideChange(db, ws, id, "applied", user);
    const applied = await send();
    expect(applied[0].startsWith(plain[0])).toBe(true);
    expect(applied[0]).toContain("Seja direto.");
    expect(applied[1]).toBe(plain[1]);

    const rows = (await db.from("strategy_changes").select("id,area,before,after,status,created_at").eq("workspace_id", ws)).data as ChangeRow[];
    const original = versions(rows, { "prompt:tasks": "Seja direto." }).find((v) => v.state === "substituída")!;
    await restoreVersion(db, ws, original.id, user, "dono");
    expect(await readText(db, ws, "prompt:tasks")).toBe("");
    expect(await send()).toEqual(plain);
    const settings = await db.from("radar_settings").select("channels").eq("workspace_id", ws).single();
    expect((settings.data as { channels: object }).channels).toMatchObject({ email: { mode: "off" } });
  });
});

describe("diff", () => {
  it("marca o que saiu, o que entrou e o que ficou", () => {
    expect(diffText("a b c", "a c d", "word")).toEqual([
      { op: "same", text: "a " }, { op: "del", text: "b " }, { op: "same", text: "c " }, { op: "add", text: "d" },
    ]);
    expect(diffText("x\ny", "x\nz", "line")).toEqual([
      { op: "same", text: "x\n" }, { op: "del", text: "y" }, { op: "add", text: "z" },
    ]);
    expect(diffText("igual", "igual", "word")).toEqual([{ op: "same", text: "igual" }]);
    expect(diffText("", "novo", "word")).toEqual([{ op: "add", text: "novo" }]);
  });
});

describe("orientação chega ao modelo", () => {
  it("atendimento e licitações: depois das regras fixas; vazia não muda nada", async () => {
    const seen: string[] = [];
    const input = { today: "2026-03-01", texts: ["quero canecas"], form: {}, record: {}, operator: {}, name: null, catalog: [], kits: [], knowledge: [] };
    for (const guidance of ["", "\nG"]) {
      await qualify({ ...input, guidance }, async (system) => { seen.push(system); return { error: "x" }; });
    }
    expect(seen).toEqual([AI_SYSTEM, `${AI_SYSTEM}\nG`]);
    const sent: string[] = [];
    const deps: AiDeps = { apiKey: "k", model: "m", limit: 1e9, used: async () => 0, record: async () => {},
      fetch: (async (_url: unknown, init: { body: string }) => { sent.push(JSON.parse(init.body).instructions); return new Response("{}", { status: 500 }); }) as typeof fetch };
    const tender = { agency: "a", object: "o", items: [] };
    await summarizeTender(deps, tender, "", "r");
    await summarizeTender(deps, tender, "", "r", "\nG");
    expect(sent[1]).toBe(`${sent[0]}\nG`);
  });
});
