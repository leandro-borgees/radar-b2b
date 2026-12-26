/** Envios por API autorizados por uma pessoa: publicação em rede social e resposta a avaliação do Google. */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ModuleJobs } from "@/lib/jobs";
import { missingTable } from "@/modules/seasonal/due";
import { runReply } from "@/modules/reputation/google-reviews";
import { runDelivery } from "./social-adapter";

/**
 * Entregas que o job não vai mais resolver (tentativas esgotadas ou processo morto):
 * envio parado vira incerto, autorização vencida vira não publicada. Nada é reenviado.
 */
export async function closeStaleDeliveries(db: SupabaseClient, now = new Date()) {
  const stuck = await db.from("social_deliveries").update({ state: "uncertain", error: "O envio foi interrompido sem resposta." })
    .eq("state", "sending").lt("attempted_at", new Date(now.getTime() - 60 * 60_000).toISOString());
  if (stuck.error) {
    if (missingTable(stuck.error)) return;
    throw new Error(stuck.error.message);
  }
  const expired = await db.from("social_deliveries").update({ state: "failed", error: "A janela autorizada passou sem envio. Autorize de novo." })
    .eq("state", "approved").lt("expires_at", now.toISOString());
  if (expired.error) throw new Error(expired.error.message);
}

export const jobs: ModuleJobs = {
  schedule: (db) => closeStaleDeliveries(db),
  handlers: {
    "social.publish": (job, db) => runDelivery(job, db),
    "reputation.reply": (job, db) => runReply(job, db),
  },
};
