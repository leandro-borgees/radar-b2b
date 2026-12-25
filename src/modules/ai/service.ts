import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { fetchAll } from "@/modules/reports/fetch";
import { runTask } from "./client";
import { pickProvider } from "./provider";
import type { Product, TaskName } from "./tasks";

/** workspaceId deve vir de requireContext. ai_usage só é gravável pelo servidor. */
export function assist(workspaceId: string, task: TaskName, text: string, catalog: Product[] = []) {
  const raw = process.env.OPENAI_MONTHLY_TOKEN_LIMIT, limit = Number(raw);
  const ai = pickProvider(process.env);
  return runTask({
    provider: ai?.provider, apiKey: ai?.apiKey, model: ai?.model,
    claude: ai?.provider === "anthropic" ? new Anthropic({ apiKey: ai.apiKey, timeout: 45_000, maxRetries: 0 }) : undefined,
    limit: raw && Number.isFinite(limit) && limit >= 0 ? limit : 200000,
    fetch,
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
  }, task, text, catalog);
}
