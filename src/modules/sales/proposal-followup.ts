/**
 * Acompanhamento da proposta enviada por e-mail: usa o motor de cadências, que já confere opt-out,
 * aprovação, horários, parada de emergência e resposta em cada passo. Aqui só se decide quem entra.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { openFlows } from "@/modules/cadence/flows";
import { enroll, ensureDefaultCadences, stopEnrollments } from "@/modules/cadence/service";
import { must } from "@/modules/whatsapp/context";

export async function startEmailFollowUp(db: SupabaseClient, ws: string, o: {
  opportunityId: string; contactId: string | null; versionId: string; now?: Date;
}): Promise<{ ok: boolean; reason?: string }> {
  const no = (reason: string) => ({ ok: false, reason });
  const version = must(await db.from("quote_versions").select("quote_id,status").eq("workspace_id", ws).eq("id", o.versionId).maybeSingle()) as
    { quote_id: string; status: string } | null;
  if (version?.status !== "published") return no("Versão não está mais publicada.");

  const find = async () => must(await db.from("cadences").select("id,active").eq("workspace_id", ws).eq("purpose", "proposal")) as
    { id: string; active: boolean }[];
  let cadences = await find();
  if (!cadences.length) {
    await ensureDefaultCadences(db, ws);
    cadences = await find();
  }
  const cadence = cadences.find((c) => c.active);
  if (!cadence) return no("Cadência de proposta desativada.");

  // Acompanhamento de versão anterior pelo WhatsApp encerra; a chave antiga, sem versão, continua valendo.
  const key = `proposal:${version.quote_id}:${o.versionId}`;
  const sequences = must(await db.from("sequences").select("id,dedupe_key").eq("workspace_id", ws)
    .eq("opportunity_id", o.opportunityId).in("status", ["active", "paused"])) as { id: string; dedupe_key: string }[];
  for (const s of sequences.filter((s) => s.dedupe_key.startsWith(`proposal:${version.quote_id}:`) && s.dedupe_key !== key)) {
    must(await db.from("sequences").update({ status: "stopped", stop_reason: "Nova versão da proposta", next_at: null })
      .eq("workspace_id", ws).eq("id", s.id));
  }
  // Um acompanhamento por vez: reativação ou WhatsApp da proposta já em curso têm precedência.
  if (o.contactId) {
    const flows = await openFlows(db, ws, o.contactId);
    if (flows.reactivation || flows.proposalFollowup) return no("Já há outro acompanhamento deste contato.");
  }
  const open = must(await db.from("cadence_enrollments").select("id,cadence_id,dedupe_key,status").eq("workspace_id", ws)
    .eq("opportunity_id", o.opportunityId).in("status", ["active", "paused"])) as
    { id: string; cadence_id: string; dedupe_key: string; status: string }[];
  const purposes = open.length
    ? (must(await db.from("cadences").select("id,purpose").eq("workspace_id", ws).in("id", open.map((e) => e.cadence_id))) as { id: string; purpose: string }[])
    : [];
  for (const e of open) {
    const purpose = purposes.find((c) => c.id === e.cadence_id)?.purpose;
    const older = e.dedupe_key.startsWith(`proposal:${version.quote_id}:`) && e.dedupe_key !== key;
    // Pausada pode estar esperando uma pessoa: não é substituída.
    const earlier = e.status === "active" && (purpose === "inbound" || purpose === "prospecting");
    if (older || earlier) {
      await stopEnrollments(db, ws, { id: e.id }, older ? "Nova versão da proposta" : "Proposta enviada: o acompanhamento da proposta assumiu");
    }
  }
  const r = await enroll(db, ws, { cadenceId: cadence.id, opportunityId: o.opportunityId, contactId: o.contactId, dedupeKey: key, now: o.now });
  return r.ok ? { ok: true } : no(r.reason);
}
