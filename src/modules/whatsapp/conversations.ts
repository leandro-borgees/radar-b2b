import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { must } from "./context";

/** wa_id brasileiro pode vir sem o nono dígito: consideramos as duas formas. */
export function phoneVariants(phone: string): string[] {
  if (/^55\d{2}9\d{8}$/.test(phone)) return [phone, phone.slice(0, 4) + phone.slice(5)];
  if (/^55\d{2}[6-9]\d{7}$/.test(phone)) return [phone, phone.slice(0, 4) + "9" + phone.slice(4)];
  return [phone];
}

/** O núcleo de conversas também guarda webchat ("web:") e e-mail ("mail:"): nada disso é número de WhatsApp. */
export const isWhatsApp = (phone: unknown) => !/^(web|mail):/.test(String(phone));
/** O endereço nunca é gravado na coluna de telefone: só o seu hash. */
export const mailPhone = (address: string) => `mail:${sha256(address.trim().toLowerCase())}`;

export type ConversationRef = {
  id: string; contact_id: string | null; opportunity_id: string | null; status: string; last_inbound_at: string | null;
};

export async function findOrCreateConversation(db: SupabaseClient, workspaceId: string,
  input: { phone: string; contactId?: string | null; connectionId?: string | null }): Promise<ConversationRef> {
  const find = async () => must(await db.from("conversations").select("id, contact_id, opportunity_id, status, last_inbound_at")
    .eq("workspace_id", workspaceId).in("phone", phoneVariants(input.phone)).limit(1))?.[0] as ConversationRef | undefined;
  const existing = await find();
  if (existing) return existing;
  const { error } = await db.from("conversations").insert({
    workspace_id: workspaceId, phone: input.phone, contact_id: input.contactId ?? null, connection_id: input.connectionId ?? null,
  });
  if (error && error.code !== "23505") throw new Error(error.message);
  const created = await find();
  if (!created) throw new Error("Não foi possível abrir a conversa.");
  return created;
}
