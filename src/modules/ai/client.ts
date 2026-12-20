import { z } from "zod";
import { asData } from "./mask";
import { fallback, SYSTEM, TASKS, type Product, type TaskName, type TaskOutput } from "./tasks";

export type AiDeps = {
  apiKey?: string; model?: string; limit: number; fetch: typeof fetch;
  used: () => Promise<number>; record: (purpose: string, tokens: number) => Promise<void>;
};
export type AiResult = { output: TaskOutput; source: "ai" | "rules"; notice?: string };
const MAX_OUTPUT = 2000;

export async function runTask(deps: AiDeps, task: TaskName, text: string, catalog: Product[] = []): Promise<AiResult> {
  const rules = (notice: string): AiResult => ({ output: fallback(task, text, catalog), source: "rules", notice });
  if (!deps.apiKey || !deps.model) return rules("IA não configurada: resultado por regras simples.");
  const t = TASKS[task];
  const input = asData(text) + (task === "products"
    ? `\nCATALOGO: ${JSON.stringify(catalog.slice(0, 200).map((p) => ({ id: p.id, name: p.name, min: p.min_quantity })))}` : "");
  // Estimativa (~3 caracteres por token) antes de gastar.
  const estimate = Math.ceil((SYSTEM.length + t.instructions.length + input.length) / 3) + MAX_OUTPUT;
  try {
    if ((await deps.used()) + estimate > deps.limit) return rules("Limite mensal de IA atingido: resultado por regras simples.");
    const schema = z.toJSONSchema(t.schema) as Record<string, unknown>;
    delete schema.$schema;
    const res = await deps.fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${deps.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: deps.model, instructions: `${SYSTEM}\n${t.instructions}`, input, store: false, max_output_tokens: MAX_OUTPUT,
        text: { format: { type: "json_schema", name: task, strict: true, schema } },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return rules(`IA indisponível (HTTP ${res.status}): resultado por regras simples.`);
    const body = await res.json() as {
      status?: string; usage?: { total_tokens?: number };
      output?: { type: string; content?: { type: string; text?: string }[] }[];
    };
    await deps.record(task, body.usage?.total_tokens ?? estimate);
    const content = (body.output ?? []).filter((o) => o.type === "message").flatMap((o) => o.content ?? []);
    if (body.status !== "completed" || content.some((c) => c.type === "refusal"))
      return rules("A IA não concluiu a resposta: resultado por regras simples.");
    const output = t.schema.parse(JSON.parse(content.filter((c) => c.type === "output_text").map((c) => c.text).join(""))) as TaskOutput;
    if (output.suggestions) {
      const known = new Set(catalog.map((p) => p.id));
      output.suggestions = output.suggestions.filter((s) => known.has(s.product_id)).slice(0, 5);
    }
    return { output, source: "ai" };
  } catch {
    return rules("Falha na IA: resultado por regras simples.");
  }
}
