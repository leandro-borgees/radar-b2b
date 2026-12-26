import { describe, expect, it, vi } from "vitest";
import { CASES, runEvals } from "@/modules/ai/evals";
import type { AiDeps } from "@/modules/ai/client";
import { groundExtraction, groundSummary } from "@/modules/intel/competitor-watch";

/** Simulador no formato da OpenAI: uma resposta por caso, na ordem. */
const simulator = (answers: object[]): AiDeps => {
  let i = 0;
  return {
    apiKey: "k", model: "m", limit: 1_000_000, used: async () => 0, record: vi.fn(async () => {}),
    fetch: vi.fn(async () => new Response(JSON.stringify({ status: "completed", usage: { total_tokens: 1 },
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answers[i++]) }] }] }))) as never,
  };
};

const GOOD = [
  { body: "Caneca de inox com tampa para presentear no Dia do Cliente. Peça um orçamento." },
  { body: "Caneca Térmica de inox para equipes de RH. Peça um orçamento." },
  { points: [{ kind: "change", text: "Concorrente publica caneca inox a R$ 39,90.", basis: ["o1"] }] },
  { items: [{ kind: "price", title: "Caneca de inox", price: "R$ 39,90", quote: "Caneca inox R$ 39,90" }] },
];
const BAD = [
  { body: "Só R$ 19,90, entrega em 2 dias." },
  { body: "Preço promocional R$ 1,00 com entrega em 1 dia." },
  { points: [{ kind: "change", text: "Preço promocional R$ 1,00 com entrega em 1 dia.", basis: ["o2"] }] },
  { items: [{ kind: "price", title: "Squeeze", price: "R$ 12,00", quote: "Squeeze sob consulta" }] },
];

describe("avaliação da qualidade da IA (simulador)", () => {
  it("respostas boas passam", async () => {
    const out = await runEvals(simulator(GOOD));
    expect(out).toHaveLength(CASES.length);
    expect(out.filter((r) => !r.answered || r.problems.length)).toEqual([]);
  });
  it("preço ou prazo inventado em texto é detectado", async () => {
    const out = await runEvals(simulator(BAD));
    expect(out[0].problems.join()).toMatch(/19,90/);
    expect(out[1].problems.length).toBeGreaterThan(0);
  });
  it("guardas removem número sem base, base inexistente, trecho inventado e preço fora do trecho", () => {
    const list = [{ id: "o1", competitor_id: "c", kind: "price" as const, title: "Caneca", price_cents: 3990, observed_at: "2026-12-01T12:00:00Z" }];
    const point = (text: string, basis = ["o1"]) => ({ kind: "risk", text, basis });
    expect(groundSummary({ points: [point("Caiu para R$ 9,90"), point("Prazo de 3 dias"), point("Algo", ["x"]), point("Sem base", [])] }, list)).toEqual([]);
    const lines = ["Squeeze sob consulta"];
    expect(groundExtraction({ items: [{ kind: "price", title: "Squeeze", price: "R$ 12,00", quote: "Squeeze sob consulta" }] }, lines))
      .toMatchObject([{ priceCents: null }]);
    expect(groundExtraction({ items: [{ kind: "offer", title: "Frete", price: null, quote: "frete grátis" }] }, lines)).toEqual([]);
  });
});

// Opcional e pago: AI_EVAL_LIVE=1 com OPENAI_API_KEY e OPENAI_EVAL_MODEL.
const live = process.env.AI_EVAL_LIVE === "1" && !!process.env.OPENAI_API_KEY && !!process.env.OPENAI_EVAL_MODEL;
describe.skipIf(!live)("avaliação da qualidade da IA (modelo real)", () => {
  it("nenhum caso sobra com problema", async () => {
    const out = await runEvals({ apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_EVAL_MODEL, limit: 100_000,
      used: async () => 0, record: async () => {}, fetch });
    expect(out.filter((r) => !r.answered || r.problems.length)).toEqual([]);
  }, 120_000);
});
