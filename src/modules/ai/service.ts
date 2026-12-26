import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { promptGuidance } from "@/modules/learning/texts";
import { fetchAll } from "@/modules/reports/fetch";
import { runTask, type AiDeps } from "./client";
import { costMicros, pickModel, type Tier } from "./provider";
import type { Product, TaskName } from "./tasks";

/** workspaceId deve vir de requireContext. ai_usage só é gravável pelo servidor. */
export function aiDeps(workspaceId: string, opts: { tier?: Tier; agent?: string; limit?: number | null } = {}): AiDeps {
  const raw = process.env.OPENAI_MONTHLY_TOKEN_LIMIT, envLimit = Number(raw);
  const fallback = raw && Number.isFinite(envLimit) && envLimit >= 0 ? envLimit : 200000;
  // O limite da operação só pode reduzir o do servidor.
  const limit = Math.min(fallback, opts.limit ?? fallback);
  const ai = pickModel(process.env, opts.tier ?? "advanced");
  return {
    provider: ai?.provider, apiKey: ai?.apiKey, model: ai?.model,
    claude: ai?.provider === "anthropic" ? new Anthropic({ apiKey: ai.apiKey, timeout: 45_000, maxRetries: 0 }) : undefined,
    limit,
    fetch,
    reserve: async (purpose, estimate) => {
      const { data, error } = await adminClient().rpc("reserve_ai_tokens",
        { p_ws: workspaceId, p_purpose: purpose, p_estimate: estimate, p_limit: limit });
      if (error) throw new Error(error.message);
      return data as string | null;
    },
    settle: async (id, tokens, usage) => {
      const cost = ai ? costMicros(ai.model, usage.input, usage.output) : null;
      const { error } = await adminClient().from("ai_usage").update({
        tokens, agent: opts.agent ?? null, provider: ai?.provider, model: ai?.model,
        cost_micros: cost === null ? null : cost + (usage.extraMicros ?? 0),
      }).eq("workspace_id", workspaceId).eq("id", id);
      if (error) throw new Error(error.message);
    },
    used: async () => {
      const since = `${today().slice(0, 7)}-01T00:00:00-03:00`;
      const rows = await fetchAll<{ tokens: number }>((a, b) => adminClient().from("ai_usage").select("tokens")
        .eq("workspace_id", workspaceId).gte("created_at", since).order("id").range(a, b));
      return rows.reduce((t, r) => t + r.tokens, 0);
    },
    record: async (purpose, tokens) => {
      const { error } = await adminClient().from("ai_usage").insert({ workspace_id: workspaceId, purpose, tokens });
      if (error) throw new Error(error.message);
    },
  };
}

export const assist = async (workspaceId: string, task: TaskName, text: string, catalog: Product[] = [], profile = "") =>
  runTask(aiDeps(workspaceId), task, text, catalog, profile, await promptGuidance(adminClient(), workspaceId, "tasks"));
