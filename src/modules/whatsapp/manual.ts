/** Contato manual (link wa.me): nada passa pela API, então a trava precisa estar na própria tela. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isSuppressed } from "@/modules/contacts/suppression";

/** Motivo para não mostrar o link, ou null. Na dúvida, bloqueia. */
export async function manualBlock(db: SupabaseClient, ws: string, o: {
  phone: string; permission: string | null; lastInboundAt: string | null;
}): Promise<string | null> {
  if (await isSuppressed(db, ws, "whatsapp", o.phone)) return "Este número pediu para não receber mensagens ou está na lista de supressão.";
  if (!o.lastInboundAt && (o.permission ?? "unknown") === "unknown") return "Não há permissão de WhatsApp registrada para este contato e não há mensagem dele nesta conversa.";
  return null;
}
