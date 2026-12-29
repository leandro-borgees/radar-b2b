/**
 * Estado de uma entrega por API (publicação ou resposta pública). Regras comuns: só quem passa de
 * "approved" para "sending" chama o provedor, e resultado sem confirmação nunca é reenviado sozinho.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { ProviderError } from "@/modules/ads/http";
import { missingTable } from "@/modules/reports/sales";

export const NEEDS_0060 = "Aplique a migração 0060 para publicar por API. Até lá, a publicação é manual.";

export type DeliveryState = "approved" | "sending" | "uncertain" | "pending_review" | "rejected" | "published" | "failed" | "revoked";
export type Delivery = {
  id: string; workspace_id: string; publication_id: string | null; reply_id: string | null; connection_id: string; target_id: string;
  payload_hash: string; text_asset_id: string | null; image_asset_id: string | null; state: DeliveryState; approved_by: string;
  expires_at: string; container_id: string | null; remote_id: string | null; remote_url: string | null; attempted_at: string | null; error: string | null;
};
export const DELIVERY_STATE: Record<DeliveryState, string> = {
  approved: "Autorizada, aguardando envio", sending: "Enviando", uncertain: "Resultado incerto: confira antes de tentar de novo",
  pending_review: "Enviada, em análise pelo Google", rejected: "Recusada pelo Google", published: "Publicada pela API (confirmada)",
  failed: "Não publicada", revoked: "Autorização retirada",
};

/** A migração 0060 ausente vira lista vazia: a tela segue no modo manual. */
export async function deliveriesFor(db: SupabaseClient, ws: string, column: "publication_id" | "reply_id", ids: string[]) {
  if (!ids.length) return { available: true, rows: [] as Delivery[] };
  const { data, error } = await db.from("social_deliveries").select("*").eq("workspace_id", ws).in(column, ids)
    .order("approved_at", { ascending: true }).limit(500);
  if (error) {
    if (missingTable(error)) return { available: false, rows: [] as Delivery[] };
    throw new Error(error.message);
  }
  return { available: true, rows: data as unknown as Delivery[] };
}

export async function loadDelivery(db: SupabaseClient, ws: string, id: string) {
  const { data, error } = await db.from("social_deliveries").select("*").eq("workspace_id", ws).eq("id", id).maybeSingle();
  if (error) {
    if (missingTable(error)) return null;
    throw new Error(error.message);
  }
  return data as unknown as Delivery | null;
}

/** Mudança condicionada ao estado atual (compare-and-set). false = outra execução chegou antes. */
export async function move(db: SupabaseClient, d: Delivery, from: DeliveryState[], patch: Partial<Delivery>) {
  const { data, error } = await db.from("social_deliveries").update(patch).eq("workspace_id", d.workspace_id).eq("id", d.id)
    .in("state", from).select("id");
  if (error) throw new Error(error.message);
  return !!data?.length;
}

/** O ID remoto é gravado mesmo que o estado tenha mudado no meio do caminho. */
export async function record(db: SupabaseClient, d: Delivery, patch: Partial<Delivery>) {
  const { error } = await db.from("social_deliveries").update(patch).eq("workspace_id", d.workspace_id).eq("id", d.id);
  if (error) throw new Error(error.message);
}

/** Recusa clara do provedor (4xx): nada foi criado. Tempo esgotado, rede ou 5xx: não se sabe. */
export const definitelyRefused = (e: unknown) => e instanceof ProviderError && e.status >= 400 && e.status < 500 && e.status !== 408;
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);
