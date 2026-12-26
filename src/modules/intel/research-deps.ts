/** Ligação do motor de pesquisa com o servidor. workspaceId vem sempre do servidor. */
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { dailyCap, dailyReserve } from "@/modules/agents/budget";
import { pickModel } from "@/modules/ai/provider";
import { aiDeps } from "@/modules/ai/service";
import { MAX_SEARCHES, type SearchDeps } from "./web-search";

export function searchDeps(workspaceId: string, opts: { agent: string; limit?: number | null }): SearchDeps {
  const ai = pickModel(process.env, "standard");
  const max = Number(process.env.RESEARCH_MAX_SEARCHES);
  return {
    ...aiDeps(workspaceId, { tier: "standard", ...opts }),
    // O teto diário da operação vale para toda pesquisa na web, do agente ou pedida na tela.
    reserve: dailyReserve((limit) => aiDeps(workspaceId, { tier: "standard", ...opts, limit }).reserve!,
      opts.limit ?? null, () => dailyCap(adminClient(), workspaceId, today())),
    claude: ai?.provider === "anthropic" ? new Anthropic({ apiKey: ai.apiKey, maxRetries: 0 }) : undefined,
    maxSearches: Number.isInteger(max) && max > 0 && max <= 10 ? max : MAX_SEARCHES,
  };
}

export const researchDailyLimit = () => {
  const n = Number(process.env.RESEARCH_DAILY_LIMIT);
  return process.env.RESEARCH_DAILY_LIMIT && Number.isInteger(n) && n >= 0 ? n : undefined;
};
