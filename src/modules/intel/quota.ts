/**
 * Cota diária e mensal de pesquisa paga. Cada vaga é uma linha de agent_memory: o índice único
 * (operação, agente, chave) torna a reserva atômica sem migração. db = service_role.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const DAILY_LIMIT = 20;
export const MONTHLY_LIMIT = 300;
export const NO_RUNS_TABLE = "Pesquisa paga bloqueada: o registro de pesquisas não existe no banco (migração 0021).";
export const missingTable = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205";

const AGENT = "research_quota";
export type Limits = { daily?: number; monthly?: number };
export type Slot = { release: () => Promise<void> } | { error: string };
export type Quota = () => Promise<Slot>;

/** Ocupa a primeira vaga livre do período; null = período esgotado. */
async function take(db: SupabaseClient, workspaceId: string, prefix: string, limit: number) {
  const used = await db.from("agent_memory").select("key").eq("workspace_id", workspaceId).eq("agent", AGENT)
    .like("key", `${prefix}:%`).limit(limit + 1);
  if (used.error) throw new Error(used.error.message);
  const taken = new Set((used.data ?? []).map((r) => r.key as string));
  if (taken.size >= limit) return null;
  for (let n = 1; n <= limit; n++) {
    const key = `${prefix}:${n}`;
    if (taken.has(key)) continue;
    const { error } = await db.from("agent_memory").insert({
      workspace_id: workspaceId, agent: AGENT, key, value: { at: new Date().toISOString() }, source: "cota de pesquisa",
    });
    if (!error) return key;
    // Outra reserva levou esta vaga: tenta a próxima. Qualquer outra falha bloqueia.
    if (error.code !== "23505") throw new Error(error.message);
  }
  return null;
}

const free = async (db: SupabaseClient, workspaceId: string, key: string) => {
  const { error } = await db.from("agent_memory").delete().eq("workspace_id", workspaceId).eq("agent", AGENT).eq("key", key);
  // Não devolver é seguro (conta a mais, nunca a menos).
  if (error) console.error(error.message);
};

/** Reserva uma pesquisa no mês e no dia, antes de chamar a API. */
export async function reserveSearch(db: SupabaseClient, workspaceId: string, day: string, limits: Limits = {}): Promise<Slot> {
  const month = await take(db, workspaceId, `m:${day.slice(0, 7)}`, limits.monthly ?? MONTHLY_LIMIT);
  if (!month) return { error: "Cota mensal de pesquisas atingida." };
  const daily = await take(db, workspaceId, `d:${day}`, limits.daily ?? DAILY_LIMIT);
  if (!daily) {
    await free(db, workspaceId, month);
    return { error: "Cota diária de pesquisas atingida. Tente amanhã." };
  }
  return { release: async () => { await free(db, workspaceId, daily); await free(db, workspaceId, month); } };
}

/**
 * Cota usada por toda chamada paga de pesquisa. Sem a tabela de histórico, bloqueia.
 * `dailyOverride`, quando informado, é consultado a cada reserva (nunca fixado na criação) e vale
 * só para este workspace: pedido do dono para ampliar a cota diária de um workspace específico, sem
 * tocar no padrão global nem nos demais tenants (01/01/2027).
 */
export const searchQuota = (
  db: SupabaseClient, workspaceId: string, day: () => string, limits: Limits = {},
  dailyOverride?: () => Promise<number | undefined>,
): Quota => async () => {
  const runs = await db.from("research_runs").select("id").eq("workspace_id", workspaceId).limit(1);
  if (runs.error) {
    if (missingTable(runs.error)) return { error: NO_RUNS_TABLE };
    throw new Error(runs.error.message);
  }
  const daily = (await dailyOverride?.()) ?? limits.daily;
  return reserveSearch(db, workspaceId, day(), { ...limits, daily });
};
