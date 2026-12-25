export type Provider = "anthropic" | "openai";
type Env = Record<string, string | undefined>;
export const CLAUDE_MODEL = "claude-opus-5-6";

/**
 * Claude se houver chave; senão OpenAI; senão regras (null).
 * AI_PROVIDER força um provedor; se ele não estiver configurado, usa regras (nunca envia ao outro).
 */
export function pickProvider(env: Env): { provider: Provider; apiKey: string; model: string } | null {
  const claude = env.ANTHROPIC_API_KEY
    ? { provider: "anthropic" as const, apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL || CLAUDE_MODEL } : null;
  const openai = env.OPENAI_API_KEY && env.OPENAI_MODEL
    ? { provider: "openai" as const, apiKey: env.OPENAI_API_KEY, model: env.OPENAI_MODEL } : null;
  const forced = env.AI_PROVIDER?.trim().toLowerCase();
  if (forced === "anthropic") return claude;
  if (forced === "openai") return openai;
  return claude ?? openai;
}
