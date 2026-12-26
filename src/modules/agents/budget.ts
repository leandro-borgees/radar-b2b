/** Teto diário de IA por operação. Guardado na memória do diretor: só o servidor grava. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/modules/reports/fetch";

const KEY = "daily_token_limit";

export async function dailyLimit(db: SupabaseClient, workspaceId: string): Promise<number | null> {
  const { data, error } = await db.from("agent_memory").select("value").eq("workspace_id", workspaceId)
    .eq("agent", "director").eq("key", KEY).maybeSingle();
  if (error) throw new Error(error.message);
  const n = (data?.value as { tokens?: unknown } | undefined)?.tokens;
  return typeof n === "number" && n >= 0 ? n : null;
}

/** null remove o teto. Exige cliente service_role; quem chama confere o papel. */
export async function setDailyLimit(db: SupabaseClient, workspaceId: string, tokens: number | null) {
  const { error } = await db.from("agent_memory").upsert({
    workspace_id: workspaceId, agent: "director", key: KEY, value: { tokens }, source: "operador", updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id,agent,key" });
  if (error) throw new Error(error.message);
}

/** Tokens usados ou reservados desde o início do dia `day` (horário de São Paulo, como em reserve_ai_tokens). */
export async function tokensUsed(db: SupabaseClient, workspaceId: string, day: string) {
  const rows = await fetchAll<{ tokens: number }>((a, b) => db.from("ai_usage").select("tokens")
    .eq("workspace_id", workspaceId).gte("created_at", `${day}T00:00:00-03:00`).order("id").range(a, b));
  return rows.reduce((t, r) => t + r.tokens, 0);
}
