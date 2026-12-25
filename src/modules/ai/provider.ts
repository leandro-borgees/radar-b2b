export type Provider = "anthropic" | "openai";
type Env = Record<string, string | undefined>;
/** Teto definido pelo dono: nenhum modelo acima do Sonnet. */
export const CLAUDE_MODEL = "claude-sonnet-5-6";
const ABOVE_CAP = /opus|fable|mythos/i;
/** Variável de ambiente apontando para modelo acima do teto é ignorada. */
const capped = (model: string | undefined, fallback: string) => (model && !ABOVE_CAP.test(model) ? model : fallback);
export const CLAUDE_STANDARD = "claude-sonnet-5-6";
export const CLAUDE_ECONOMY = "claude-haiku-5-5";
/** Tarefas simples vão para o modelo econômico; estratégia e análise complexa, para o mais capaz. */
export type Tier = "economy" | "standard" | "advanced";

/** Mesmo provedor de pickProvider, com o modelo do nível pedido. */
export function pickModel(env: Env, tier: Tier) {
  const ai = pickProvider(env);
  if (!ai || tier === "advanced") return ai;
  const model = ai.provider === "anthropic"
    ? (tier === "economy" ? capped(env.ANTHROPIC_MODEL_ECONOMY, CLAUDE_ECONOMY) : capped(env.ANTHROPIC_MODEL_STANDARD, CLAUDE_STANDARD))
    // OpenAI: sem nomes presumidos; usa o configurado se não houver um econômico.
    : (tier === "economy" && env.OPENAI_MODEL_ECONOMY) || ai.model;
  return { ...ai, model };
}

/** Preço de lista em US$ por milhão de tokens (entrada, saída), conferido em 25/12/2026. Haiku é o piso publicado. */
const PRICES: Record<string, [number, number]> = {
  "claude-sonnet-5-6": [2, 10], "claude-haiku-5-5": [0.1, 0.5],
};
/** Custo estimado em milionésimos de dólar; null se o preço do modelo não for conhecido. */
export function costMicros(model: string, input: number, output: number) {
  const price = PRICES[model];
  return price ? Math.round(input * price[0] + output * price[1]) : null;
}

/**
 * Claude se houver chave; senão OpenAI; senão regras (null).
 * AI_PROVIDER força um provedor; se ele não estiver configurado, usa regras (nunca envia ao outro).
 */
export function pickProvider(env: Env): { provider: Provider; apiKey: string; model: string } | null {
  const claude = env.ANTHROPIC_API_KEY
    ? { provider: "anthropic" as const, apiKey: env.ANTHROPIC_API_KEY, model: capped(env.ANTHROPIC_MODEL, CLAUDE_MODEL) } : null;
  const openai = env.OPENAI_API_KEY && env.OPENAI_MODEL
    ? { provider: "openai" as const, apiKey: env.OPENAI_API_KEY, model: env.OPENAI_MODEL } : null;
  const forced = env.AI_PROVIDER?.trim().toLowerCase();
  if (forced === "anthropic") return claude;
  if (forced === "openai") return openai;
  return claude ?? openai;
}
