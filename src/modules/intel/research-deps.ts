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
      { daily: researchDailyLimit(), monthly: envLimit("RESEARCH_MONTHLY_LIMIT") },
      () => workspaceDailyLimitOverride(adminClient(), workspaceId)),
    claude: ai?.provider === "anthropic" ? new Anthropic({ apiKey: ai.apiKey, maxRetries: 0 }) : undefined,
    maxSearches: resolveMaxSearches(opts.agent, process.env.RESEARCH_MAX_SEARCHES),
  };
}

const envLimit = (name: string) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isInteger(n) && n >= 0 ? n : undefined;
};
export const researchDailyLimit = () => envLimit("RESEARCH_DAILY_LIMIT");

/**
 * Ampliação temporária da cota diária de pesquisa, exclusiva de um workspace: lida de
 * `workspaces.commercial_rules.research_daily_limit` (coluna já existente, sem migração), nunca do
 * ambiente — nunca afeta outro tenant. Ausente ou inválida, sem efeito (cai no padrão global/20).
 */
export async function workspaceDailyLimitOverride(db: ReturnType<typeof adminClient>, workspaceId: string) {
  const { data, error } = await db.from("workspaces").select("commercial_rules").eq("id", workspaceId).maybeSingle();
  if (error || !data) return undefined;
  const n = (data.commercial_rules as Record<string, unknown> | null)?.research_daily_limit;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : undefined;
}
