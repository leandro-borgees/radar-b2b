/** Supressão por canal (tabela suppressions). Outras frentes usam isSuppressed antes de abordar. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { phoneE164 } from "@/lib/format";
import { phoneVariants } from "@/modules/whatsapp/conversations";

export type Channel = "email" | "phone" | "whatsapp";

export function suppressionValues(channel: Channel | "any", value: string): string[] {
  if (channel === "email" || (channel === "any" && value.includes("@"))) {
    const e = value.trim().toLowerCase();
    return e ? [e] : [];
  }
  const p = phoneE164(value);
  return p ? phoneVariants(p) : [];
}

/** Só a tabela de supressões (registro definitivo), sem o descadastro do contato. */
export async function hasSuppression(db: SupabaseClient, ws: string, channel: Channel, value: string): Promise<boolean> {
  const { data, error } = await db.from("suppressions").select("id").eq("workspace_id", ws)
    .in("channel", [channel, "any"]).in("value", suppressionValues(channel, value)).limit(1);
  if (error) throw new Error(error.message);
  return Boolean(data?.length);
}

/**
 * true = não abordar. Considera o canal e "any"; para WhatsApp, também o descadastro gravado no contato.
 * Valor ilegível devolve true e erro de banco lança: na dúvida, não se envia.
 */
export async function isSuppressed(db: SupabaseClient, ws: string, channel: Channel, value: string): Promise<boolean> {
  const values = suppressionValues(channel, value);
  if (!values.length) return true;
  if (await hasSuppression(db, ws, channel, value)) return true;
  if (channel !== "whatsapp") return false;
  const out = await db.from("contacts").select("id").eq("workspace_id", ws).in("phone", values)
    .eq("whatsapp_permission", "opted_out").limit(1);
  if (out.error) throw new Error(out.error.message);
  return Boolean(out.data?.length);
}

/** Supressão não se apaga nem se reescreve: repetir não altera o registro original. */
export async function suppress(db: SupabaseClient, ws: string, channel: Channel | "any", value: string, reason: string) {
  const [normalized] = suppressionValues(channel, value);
  if (!normalized) throw new Error("Valor inválido para supressão.");
  const { error } = await db.from("suppressions").upsert(
    { workspace_id: ws, channel, value: normalized, reason: reason.slice(0, 300) },
    { onConflict: "workspace_id,channel,value", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}
