/**
 * Reserva atômica sobre o índice único (provider, dedupe_key) de webhook_events (tabela só do servidor):
 * quem insere primeiro leva. Com `windowMs`, uma reserva mais velha que a janela pode ser retomada,
 * também por uma única chamada (o update condicional só acha a linha uma vez). Exige service_role.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export async function reserve(db: SupabaseClient, scope: string, key: string,
  o: { ws: string; now: Date; windowMs?: number; payload?: Record<string, unknown> }) {
  const row = { payload: o.payload ?? {}, received_at: o.now.toISOString(), processed_at: o.now.toISOString() };
  const { error } = await db.from("webhook_events").insert({ provider: scope, dedupe_key: key, workspace_id: o.ws, ...row });
  if (!error) return true;
  if (error.code !== "23505") throw new Error(error.message);
  if (o.windowMs === undefined) return false;
  const old = await db.from("webhook_events").update(row).eq("provider", scope).eq("dedupe_key", key)
    .lt("received_at", new Date(o.now.getTime() - o.windowMs).toISOString()).select("dedupe_key");
  if (old.error) throw new Error(old.error.message);
  return !!old.data?.length;
}

export async function release(db: SupabaseClient, scope: string, key: string) {
  const { error } = await db.from("webhook_events").delete().eq("provider", scope).eq("dedupe_key", key);
  if (error) throw new Error(error.message);
}

/** Uma das `limit` vagas do balde; null = teto atingido. Devolve a chave para liberar se nada sair. */
export async function reserveSlot(db: SupabaseClient, scope: string, bucket: string, limit: number,
  o: Parameters<typeof reserve>[3]) {
  for (let i = 1; i <= limit; i++) {
    if (await reserve(db, scope, `${bucket}:${i}`, o)) return `${bucket}:${i}`;
  }
  return null;
}
