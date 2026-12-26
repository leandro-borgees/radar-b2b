/** Junta os fatos de uma oportunidade para decidir mensagem e elegibilidade. Sem relacionamentos embutidos. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { contextualApproach, type Approach } from "@/modules/crm/approach";
import { isProtected } from "@/modules/crm/service";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { inboundSince } from "@/modules/scoring/sla";
import { canonicalStage } from "@/modules/crm/stages";
import { NEGOTIATION_STAGES } from "@/modules/whatsapp/eligibility";
import { contactBlock, type Purpose, type Suppression } from "./eligibility";

export const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

export type Contact = {
  id: string; company_id: string | null; name: string; email: string | null; phone: string | null;
  whatsapp_permission: string; status: string | null; department: string | null;
};
const CONTACT = "id,company_id,name,email,phone,whatsapp_permission,status,department";

/** Paginado: o PostgREST corta em 1000 linhas e descadastro não pode ficar de fora. */
export const loadSuppressions = (db: SupabaseClient, ws: string) =>
  fetchAll<Suppression>((a, b) => db.from("suppressions").select("channel,value").eq("workspace_id", ws).order("id").range(a, b));

const usable = (c: Contact) => !!(c.email || c.phone) && !["invalid", "ineligible", "outdated"].includes(c.status ?? "");

/**
 * Primeiro atendimento registrado fora do first_response_at (histórico antigo, WhatsApp):
 * contato manual (exceto tentativa sem resposta) ou mensagem enviada na conversa ligada.
 */
export async function firstResponses(db: SupabaseClient, ws: string, opportunityIds: string[]) {
  const first = new Map<string, string>();
  const keep = (opp: string, at: string) => { if (!first.has(opp) || at < first.get(opp)!) first.set(opp, at); };
  for (const part of chunks(opportunityIds)) {
    const [activities, conversations] = await Promise.all([
      fetchAll<{ opportunity_id: string; body: string | null; occurred_at: string }>((a, b) => db.from("activities")
        .select("opportunity_id,body,occurred_at").eq("workspace_id", ws).eq("kind", "contact_manual").in("opportunity_id", part).order("id").range(a, b)),
      fetchAll<{ id: string; opportunity_id: string }>((a, b) => db.from("conversations").select("id,opportunity_id")
        .eq("workspace_id", ws).in("opportunity_id", part).order("id").range(a, b)),
    ]);
    for (const x of activities) if (x.body !== "Não atendeu") keep(x.opportunity_id, x.occurred_at);
    for (const ids of chunks(conversations.map((c) => c.id))) {
      const sent = await fetchAll<{ conversation_id: string; created_at: string; status: string }>((a, b) => db.from("messages")
        .select("conversation_id,created_at,status").eq("workspace_id", ws).in("conversation_id", ids).in("direction", ["out", "manual_log"]).order("id").range(a, b));
      for (const m of sent) {
        if (!["failed", "blocked"].includes(m.status)) keep(conversations.find((c) => c.id === m.conversation_id)!.opportunity_id, m.created_at);
      }
    }
  }
  return first;
}

export async function loadContext(db: SupabaseClient, ws: string, opportunityId: string, contactId?: string | null) {
  const opp = must(await db.from("opportunities")
    .select("id,title,company_id,contact_id,event_id,stage_id,signal,signal_reason,dedupe_key,first_origin,created_at,inbound_at,first_response_at,needs_triage")
    .eq("workspace_id", ws).eq("id", opportunityId).maybeSingle()) as null | {
      id: string; title: string; company_id: string | null; contact_id: string | null; event_id: string | null; stage_id: string;
      signal: string; signal_reason: string; dedupe_key: string | null; first_origin: { channel?: string } | null;
      created_at: string; inbound_at: string | null; first_response_at: string | null; needs_triage: boolean;
    };
  if (!opp) throw new Error("Oportunidade não encontrada.");
  const stage = must(await db.from("funnel_stages").select("*").eq("workspace_id", ws).eq("id", opp.stage_id).single()) as { name: string; kind: string; key?: string | null };
  const company = opp.company_id
    ? must(await db.from("companies").select("name,segment").eq("workspace_id", ws).eq("id", opp.company_id).maybeSingle()) as { name: string; segment: string | null } | null
    : null;
  const people = new Map<string, Contact>();
  for (const id of [contactId, opp.contact_id]) {
    if (!id || people.has(id)) continue;
    const c = must(await db.from("contacts").select(CONTACT).eq("workspace_id", ws).eq("id", id).maybeSingle()) as Contact | null;
    // Só o contato da própria oportunidade ou da mesma empresa.
    if (c && (c.id === opp.contact_id || (!!opp.company_id && c.company_id === opp.company_id))) people.set(c.id, c);
  }
  if (opp.company_id) {
    for (const c of must(await db.from("contacts").select(CONTACT).eq("workspace_id", ws).eq("company_id", opp.company_id).order("name").limit(200)) as Contact[]) {
      people.set(c.id, c);
    }
  }
  const suppressions = await loadSuppressions(db, ws);
  const all = [...people.values()];
  const chosenId = contactId ?? opp.contact_id;
  // Escolha explícita ou contato da oportunidade; sem isso, o primeiro que pode ser contatado.
  const contact = (chosenId ? people.get(chosenId) : all.find((c) => usable(c) && !contactBlock(c, suppressions))) ?? null;
  const blocked = contact ? contactBlock(contact, suppressions)
    : all.length && all.every((c) => contactBlock(c, suppressions)) ? "Todos os contatos estão descadastrados ou suprimidos" : null;

  let event: { name: string; evidence: string; template: string | null } | null = null;
  if (opp.event_id && opp.company_id) {
    const part = (must(await db.from("participations").select("evidence_url,verified_at").eq("workspace_id", ws)
      .eq("event_id", opp.event_id).eq("company_id", opp.company_id).limit(1)) as { evidence_url: string | null; verified_at: string | null }[])[0];
    if (part?.evidence_url || part?.verified_at) {
      const e = must(await db.from("events").select("name,approach_text").eq("workspace_id", ws).eq("id", opp.event_id).single()) as { name: string; approach_text: string | null };
      event = { name: e.name, template: e.approach_text, evidence: part.evidence_url ? `Participação em ${e.name}: ${part.evidence_url}` : `Participação em ${e.name} verificada.` };
    }
  }
  const signal = (must(await db.from("signals").select("kind,description,source_name,source_url").eq("workspace_id", ws)
    .eq("opportunity_id", opp.id).eq("fact_level", "confirmed").limit(1)) as { kind: string; description: string; source_name: string; source_url: string | null }[])[0];
  const inbound = !!inboundSince(opp);
  const protectedAccount = opp.company_id ? await isProtected(db, ws, opp.company_id) : false;
  const name = company?.name ?? contact?.name ?? opp.title;

  const approach = (workspaceName: string, purpose?: Purpose): Approach => contextualApproach({
    company: name, workspace: workspaceName, event, inbound: inbound && purpose !== "prospecting",
    confirmedSignal: signal ? { kind: signal.kind, evidence: `${signal.description} (${signal.source_url ?? signal.source_name})` } : null,
    purpose: purpose === "proposal" || purpose === "repurchase" || purpose === "partner" ? purpose : undefined,
    segment: company?.segment, department: contact?.department,
  });
  return { opp, stage, name, contact, contacts: all, suppressions, blocked, protectedAccount, inbound, approach };
}
export type Context = Awaited<ReturnType<typeof loadContext>>;

export const purposeOf = (c: Context): Purpose =>
  c.inbound ? "inbound" : NEGOTIATION_STAGES.includes(canonicalStage(c.stage)) ? "proposal" : "prospecting";
