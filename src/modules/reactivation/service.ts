import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { contactBlock } from "@/modules/cadence/eligibility";
import { createOpportunity, isProtected } from "@/modules/crm/service";
import { automationBlock } from "@/modules/whatsapp/sequences";
import { fetchAll } from "@/modules/reports/fetch";
import { addDays, eligibility, type PastOrder, type QueueItem } from "./queue";

export const loadOrders = (db: SupabaseClient, ws: string, companyId?: string) =>
  fetchAll<PastOrder>((a, b) => {
    let q = db.from("past_orders").select("company_id,contact_id,ordered_on,item,quantity,event_name,art_reference,external_key")
      .eq("workspace_id", ws);
    if (companyId) q = q.eq("company_id", companyId);
    return q.order("ordered_on").order("id").range(a, b);
  });

/** Empresa, contato e permissão de um item da fila. `admin` só é usado após requireContext. */
export async function describeItem(db: SupabaseClient, admin: SupabaseClient, ws: string, item: QueueItem) {
  const { data: company } = await db.from("companies").select("name").eq("workspace_id", ws).eq("id", item.companyId).maybeSingle();
  let q = db.from("contacts").select("id,name,email,phone,whatsapp_permission").eq("workspace_id", ws);
  q = item.contactId ? q.eq("id", item.contactId) : q.eq("company_id", item.companyId).order("created_at").limit(1);
  const { data: contacts, error } = await q;
  if (error) throw new Error(error.message);
  const contact = contacts?.[0] ?? null;
  const protectedAccount = await isProtected(db, ws, item.companyId);
  const block = contact ? await automationBlock(admin, ws, contact.id, "marketing") : null;
  const sup = await db.from("suppressions").select("channel,value").eq("workspace_id", ws);
  if (sup.error) throw new Error(sup.error.message);
  const suppressed = Boolean(contact && contactBlock(contact, sup.data));
  return {
    companyName: (company?.name as string) ?? "Empresa", contact,
    ...eligibility({ contactId: contact?.id ?? null, permission: contact?.whatsapp_permission ?? null, protected: protectedAccount, block, suppressed }),
  };
}

/**
 * Duplica a cotação como NOVA oportunidade e NOVO orçamento (v1 em rascunho), para não
 * superar a versão da venda já fechada. Custos não são copiados: precisam ser conferidos.
 */
export async function duplicateQuote(db: SupabaseClient, ws: string, companyId: string, versionId: string, tz: string) {
  const check = (e: { message: string } | null) => { if (e) throw new Error(e.message); };
  const { data: v, error } = await db.from("quote_versions")
    .select("id,quote_id,status,items,freight_cents,discount_cents,total_cents,scope").eq("workspace_id", ws).eq("id", versionId).single();
  check(error);
  if (!v || v.status === "draft") throw new Error("Escolha uma versão já publicada.");
  const { data: quote, error: qe } = await db.from("quotes").select("number,billed_by,opportunity_id").eq("workspace_id", ws).eq("id", v.quote_id).single();
  check(qe);
  const { data: src, error: oe } = await db.from("opportunities").select("title,company_id,contact_id").eq("workspace_id", ws).eq("id", quote!.opportunity_id).single();
  check(oe);
  // A versão precisa ser da empresa cuja elegibilidade foi conferida.
  if (src!.company_id !== companyId) throw new Error("Cotação de outro cliente.");
  const opp = await createOpportunity(db, ws, {
    title: `Recompra: ${src!.title}`.slice(0, 200), signal: "observed_participation",
    signalReason: `Reativação de cliente: cotação nº ${quote!.number} duplicada (não é interesse confirmado).`,
    companyId: src!.company_id, contactId: src!.contact_id, origin: { channel: "manual" },
    dedupeKey: `requote:${v.id}:${today(tz)}`,
  });
  if (opp.blocked) throw new Error("Conta protegida: nova prospecção bloqueada.");
  const { data: existing, error: ee } = await db.from("quotes").select("id").eq("workspace_id", ws).eq("opportunity_id", opp.id).limit(1);
  check(ee);
  let quoteId = existing?.[0]?.id as string | undefined;
  if (!quoteId) {
    const { data, error: ie } = await db.from("quotes").insert({ workspace_id: ws, opportunity_id: opp.id, billed_by: quote!.billed_by }).select("id").single();
    check(ie);
    quoteId = data!.id as string;
  }
  const { data: versions, error: ve } = await db.from("quote_versions").select("id").eq("workspace_id", ws).eq("quote_id", quoteId).limit(1);
  check(ve);
  if (!versions?.length) {
    const { error: ie } = await db.from("quote_versions").insert({
      workspace_id: ws, quote_id: quoteId, version: 1, status: "draft", items: v.items,
      freight_cents: v.freight_cents, discount_cents: v.discount_cents, total_cents: v.total_cents,
      scope: `CONFERIR preço, estoque, prazo e validade antes de publicar.\n${v.scope ?? ""}`,
      delivery_estimate: null, valid_until: addDays(today(tz), 7), supply_confirmed: false, needs_margin_approval: true,
    });
    check(ie);
  }
  return quoteId;
}
