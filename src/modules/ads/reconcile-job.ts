/** Fila de conferência das mudanças em anúncios que ficaram sem resultado confirmado. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { flag } from "@/lib/env";
import { enqueue } from "@/lib/jobs";
import { RESERVATIONS, sweepReservations } from "./reservation";

type Open = { id: string; workspace_id: string; connection_id: string; status: string };

export async function queueReconciliations(db: SupabaseClient, paused: Set<string>, now = new Date(), live = flag("ALLOW_LIVE_ADS")) {
  const open = async () => {
    const { data, error } = await db.from(RESERVATIONS).select("id,workspace_id,connection_id,status")
      .in("status", ["reserved", "uncertain"]).order("created_at").limit(200);
    if (error) throw new Error(error.message);
    return ((data ?? []) as Open[]).filter((r) => !paused.has(r.workspace_id));
  };
  // Reserva abandonada por uma execução que caiu vira incerta (ou some, se nada foi tentado).
  const stale = (await open()).filter((r) => r.status === "reserved");
  for (const [ws, connection] of [...new Set(stale.map((r) => `${r.workspace_id} ${r.connection_id}`))].map((k) => k.split(" ")))
    await sweepReservations(db, ws, connection, now);
  // Sem gasto real liberado a leitura remota não acontece; enfileirar só geraria ruído.
  if (!live) return 0;
  const uncertain = (await open()).filter((r) => r.status === "uncertain");
  const slot = Math.floor(now.getTime() / (15 * 60_000));
  for (const r of uncertain) {
    await enqueue(db, { workspaceId: r.workspace_id, kind: "ads.reconcile", payload: { id: r.id }, dedupeKey: `ads.reconcile:${r.id}:${slot}` });
  }
  return uncertain.length;
}
