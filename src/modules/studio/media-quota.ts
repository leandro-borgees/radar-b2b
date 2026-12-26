/**
 * Cota diária e mensal de mídia paga, reservada antes da chamada ao provedor. Cada vaga é uma linha
 * única de webhook_events (ver @/lib/reserve): execuções simultâneas nunca passam do teto. A vaga só
 * volta quando é certo que nada foi cobrado. Exige service_role.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { release, reserveSlot } from "@/lib/reserve";

export type MediaKind = "image" | "video";
const NAME: Record<MediaKind, string> = { image: "imagens", video: "vídeos" };

export async function reserveMedia(db: SupabaseClient, ws: string, kind: MediaKind,
  limits: { daily: number; monthly: number }, now = new Date()): Promise<{ release: () => Promise<void> } | { error: string }> {
  const scope = `quota.media.${kind}`, day = today("America/Sao_Paulo", now), o = { ws, now };
  const month = await reserveSlot(db, scope, `${ws}:m:${day.slice(0, 7)}`, limits.monthly, o);
  if (!month) return { error: `Limite mensal de ${NAME[kind]} atingido.` };
  const daily = await reserveSlot(db, scope, `${ws}:d:${day}`, limits.daily, o);
  if (!daily) {
    await release(db, scope, month);
    return { error: `Limite diário de ${NAME[kind]} atingido. Tente amanhã.` };
  }
  // Não conseguir devolver conta a mais, nunca a menos: só registra.
  return { release: async () => {
    for (const key of [daily, month]) await release(db, scope, key).catch((e) => console.error(e));
  } };
}
