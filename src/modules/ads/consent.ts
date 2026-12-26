/**
 * Recusa registrada da pessoa antes de informar uma conversão à plataforma de anúncios.
 * O projeto não guarda consentimento específico para anúncios: vale o descadastro e a supressão.
 * A operação pode exigir "Marketing autorizado" (channels.privacy.ads_require_marketing).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { contactBlock, contactValues, type Contactable, type Suppression } from "@/modules/cadence/eligibility";

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  // Sem conseguir conferir, não envia.
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

/** Motivo para não enviar; null = nada registrado contra. */
export async function conversionBlock(db: SupabaseClient, ws: string, opportunityId: string): Promise<string | null> {
  const settings = must(await db.from("radar_settings").select("channels").eq("workspace_id", ws).maybeSingle()) as
    { channels: { privacy?: { ads_require_marketing?: boolean } } | null } | null;
  const required = settings?.channels?.privacy?.ads_require_marketing === true;
  const opp = must(await db.from("opportunities").select("contact_id").eq("workspace_id", ws).eq("id", opportunityId).maybeSingle()) as
    { contact_id: string | null } | null;
  const contact = opp?.contact_id
    ? must(await db.from("contacts").select("email,phone,whatsapp_permission").eq("workspace_id", ws).eq("id", opp.contact_id).maybeSingle()) as Contactable | null
    : null;
  if (contact) {
    const values = contactValues(contact);
    const suppressions = values.length
      ? must(await db.from("suppressions").select("channel,value").eq("workspace_id", ws).in("value", values)) as Suppression[] : [];
    const blocked = contactBlock(contact, suppressions);
    if (blocked) return `Não enviada: ${blocked.toLowerCase()}.`;
  }
  return required && contact?.whatsapp_permission !== "marketing"
    ? "Não enviada: a operação exige \"Marketing autorizado\" e não há esse registro." : null;
}
