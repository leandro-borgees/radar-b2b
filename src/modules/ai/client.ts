import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { asData } from "./mask";
import type { Provider } from "./provider";
import { fallback, SYSTEM, TASKS, type Product, type TaskName, type TaskOutput } from "./tasks";

export type AiDeps = {
  apiKey?: string; model?: string; limit: number; fetch: typeof fetch;
  /** Padrão: "openai". Com "anthropic", `claude` é obrigatório. */
  provider?: Provider; claude?: ClaudeClient;
  used: () => Promise<number>; record: (purpose: string, tokens: number) => Promise<void>;
  /** Reserva atômica do orçamento (execuções simultâneas). Sem ela, vale used/record. */
  reserve?: (purpose: string, estimate: number) => Promise<string | null>;
  settle?: (reservation: string, tokens: number, usage: { input: number; output: number }) => Promise<void>;
};
export type ClaudeClient = {
  beta: { messages: { create: (params: Anthropic.Beta.MessageCreateParamsNonStreaming) => PromiseLike<Anthropic.Beta.BetaMessage> } };
};
export type AiResult = { output: TaskOutput; source: "ai" | "rules"; notice?: string };
const MAX_OUTPUT = 2000;
// No Claude o raciocínio (sempre ligado) também conta em max_tokens.
const CLAUDE_MAX_OUTPUT = 8000;

/** Tokens cobrados em uma resposta do Claude, somando cada tentativa quando houve fallback. */
export function claudeTokens(usage: Anthropic.Beta.BetaUsage) {
  // Com fallback, `iterations` traz cada tentativa cobrada; o total do topo é só a do modelo que respondeu.
  const tried = usage.iterations?.length ? usage.iterations : [usage];
  return tried.reduce((n, u) => n + u.input_tokens + u.output_tokens +
    (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), 0);
}

export const aiConfigured = (deps: AiDeps) =>
  Boolean(deps.apiKey && deps.model && (deps.provider !== "anthropic" || deps.claude));

/**
 * Uma chamada com saída em JSON, respeitando o limite mensal e registrando o uso.
 * `input` já deve ter passado por asData. Não valida o JSON; quem chama valida.
 */
export async function askJson(deps: AiDeps, purpose: string, system: string, input: string, schema: z.ZodType):
  Promise<{ json: string } | { error: string }> {
  if (!aiConfigured(deps)) return { error: "IA não configurada" };
  const claude = deps.provider === "anthropic";
  const model = deps.model!;
  // Estimativa (~3 caracteres por token) antes de gastar.
  const estimate = Math.ceil((system.length + input.length) / 3) + (claude ? CLAUDE_MAX_OUTPUT : MAX_OUTPUT);
  const incomplete = { error: "A IA não concluiu a resposta" };
  const over = { error: "Limite mensal de IA atingido" };
  let reservation: string | null = null;
  if (deps.reserve) {
    reservation = await deps.reserve(purpose, estimate);
    if (!reservation) return over;
  } else if ((await deps.used()) + estimate > deps.limit) return over;
  const charge = async (tokens: number, input = 0, output = 0) => {
    if (reservation) await deps.settle!(reservation, tokens, { input, output });
    else await deps.record(purpose, tokens);
  };
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  if (claude) {
    const res = await deps.claude!.beta.messages.create({
      model, max_tokens: CLAUDE_MAX_OUTPUT, system, messages: [{ role: "user", content: input }],
      output_config: { effort: "low", format: { type: "json_schema", schema: json } },
      // O fallback de servidor não é oferecido para o Haiku.
      ...(model.startsWith("claude-haiku") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
    });
    await charge(claudeTokens(res.usage), res.usage.input_tokens, res.usage.output_tokens);
    // refusal, schema_enforcement_failed, max_tokens etc.: descarta a resposta.
    if (res.stop_reason !== "end_turn") return incomplete;
    return { json: res.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("") };
  }
  const res = await deps.fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${deps.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model, instructions: system, input, store: false, max_output_tokens: MAX_OUTPUT,
      text: { format: { type: "json_schema", name: purpose, strict: true, schema: json } },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) return { error: `IA indisponível (HTTP ${res.status})` };
  const body = await res.json() as {
    status?: string; usage?: { total_tokens?: number; input_tokens?: number; output_tokens?: number };
    output?: { type: string; content?: { type: string; text?: string }[] }[];
  };
  await charge(body.usage?.total_tokens ?? estimate, body.usage?.input_tokens, body.usage?.output_tokens);
  const content = (body.output ?? []).filter((o) => o.type === "message").flatMap((o) => o.content ?? []);
  if (body.status !== "completed" || content.some((c) => c.type === "refusal")) return incomplete;
  return { json: content.filter((c) => c.type === "output_text").map((c) => c.text).join("") };
}

export async function runTask(deps: AiDeps, task: TaskName, text: string, catalog: Product[] = [], profile = ""): Promise<AiResult> {
  const rules = (notice: string): AiResult =>
    ({ output: fallback(task, text, catalog), source: "rules", notice: `${notice}: resultado por regras simples.` });
  const t = TASKS[task];
  const input = asData(text) + (task === "products"
    ? `\nCATALOGO: ${JSON.stringify(catalog.slice(0, 200).map((p) => ({ id: p.id, name: p.name, min: p.min_quantity })))}` +
      (profile.trim() ? `\nPERFIL DO FORNECEDOR (lido do site dele):\n${asData(profile)}` : "") : "");
  try {
    const res = await askJson(deps, task, `${SYSTEM}\n${t.instructions}`, input, t.schema);
    if ("error" in res) return rules(res.error);
    const output = t.schema.parse(JSON.parse(res.json)) as TaskOutput;
    if (output.suggestions) {
      const known = new Set(catalog.map((p) => p.id));
      output.suggestions = output.suggestions.filter((s) => known.has(s.product_id)).slice(0, 5);
    }
    return { output, source: "ai" };
  } catch {
    return rules("Falha na IA");
  }
}
