/** Ligação do motor de pesquisa com o servidor. workspaceId vem sempre do servidor. */
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { dailyCap, dailyReserve } from "@/modules/agents/budget";
import { pickModel } from "@/modules/ai/provider";
import { aiDeps } from "@/modules/ai/service";
import { searchQuota } from "./quota";
import { resolveMaxSearches, type SearchDeps } from "./web-search";
import { emergencyReason } from "@/modules/maintenance/emergency";

export function searchDeps(workspaceId: string, opts: { agent: string; limit?: number | null }): SearchDeps {
  const ai = pickModel(process.env, "standard");
  return {
    ...aiDeps(workspaceId, { tier: "standard", ...opts }),
    stopped: () => emergencyReason(adminClient(), workspaceId, "research"),
    // O teto diário da operação vale para toda pesquisa na web, do agente ou pedida na tela.
    reserve: dailyReserve((limit) => aiDeps(workspaceId, { tier: "standard", ...opts, limit }).reserve!,
      opts.limit ?? null, () => dailyCap(adminClient(), workspaceId, today())),
    // Vale para toda pesquisa paga (tela, assistente, pesquisa e parcerias).
    quota: searchQuota(adminClient(), workspaceId, () => today(),
      { daily: researchDailyLimit(), monthly: envLimit("RESEARCH_MONTHLY_LIMIT") }),
    claude: ai?.provider === "anthropic" ? new Anthropic({ apiKey: ai.apiKey, maxRetries: 0 }) : undefined,
    maxSearches: resolveMaxSearches(opts.agent, process.env.RESEARCH_MAX_SEARCHES),
  };
}

const envLimit = (name: string) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isInteger(n) && n >= 0 ? n : undefined;
};
export const researchDailyLimit = () => envLimit("RESEARCH_DAILY_LIMIT");
