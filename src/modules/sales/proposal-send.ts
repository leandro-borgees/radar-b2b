/**
 * Envio automático de proposta já publicada por uma pessoa. Desligado por padrão
 * (radar_settings.channels.proposal.auto_send). Tudo é revalidado na hora; o envio passa pelo
 * ponto único do WhatsApp (elegibilidade, limite diário e simulação) e é idempotente por versão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { newToken, sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { brl, date, today } from "@/lib/format";
import { reserve } from "@/lib/reserve";
import { opportunityBlocked } from "@/modules/crm/protection";
import { advanceStage } from "@/modules/crm/service";
import { checkEligibility, must } from "@/modules/whatsapp/context";
import { findOrCreateConversation } from "@/modules/whatsapp/conversations";
import { replayStatuses } from "@/modules/whatsapp/inbound";
import { dispatch, queueMessage } from "@/modules/whatsapp/send";
import { startSequence } from "@/modules/whatsapp/sequences";
import { approvalReasons } from "./briefing";
import { COST_FIELDS, priceQuote, publicItems, type Costs } from "./pricing";
import { marginFloor } from "./quoting";

export function parseProposalPolicy(channels: unknown) {
  const p = ((channels as { proposal?: Record<string, unknown> } | null)?.proposal ?? {}) as Record<string, unknown>;
  return { autoSend: p.auto_send === true };
}

export type ProposalOutcome = { sent: boolean; reason: string; status?: string; messageId?: string };

type Version = {
  id: string; quote_id: string; version: number; status: string; items: unknown; freight_cents: number; discount_cents: number;
  total_cents: number; delivery_estimate: string | null; valid_until: string; supply_confirmed: boolean;
  margin_approved_by: string | null; published_at: string | null; created_at: string;
};

export async function autoSendProposal(db: SupabaseClient, ws: string, versionId: string,
  o: { baseUrl?: string; now?: Date; fromHour?: number; toHour?: number } = {}): Promise<ProposalOutcome> {
  const now = o.now ?? new Date();
  const no = (reason: string): ProposalOutcome => ({ sent: false, reason });
  const settings = must(await db.from("radar_settings").select("channels,automations_paused").eq("workspace_id", ws).maybeSingle()) as
    { channels: unknown; automations_paused: boolean } | null;
  if (!parseProposalPolicy(settings?.channels).autoSend) return no("Envio automático de proposta desligado.");
  if (settings?.automations_paused) return no("Automações interrompidas.");

  const space = must(await db.from("workspaces").select("name,timezone,commercial_rules").eq("id", ws).single()) as
    { name: string; timezone: string; commercial_rules: Record<string, number> };
  const v = must(await db.from("quote_versions").select("id,quote_id,version,status,items,freight_cents,discount_cents,total_cents,delivery_estimate,valid_until,supply_confirmed,margin_approved_by,published_at,created_at")
    .eq("workspace_id", ws).eq("id", versionId).maybeSingle()) as Version | null;
  if (!v || v.status !== "published" || !v.supply_confirmed) return no("Versão não está publicada e conferida.");
  const day = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
  if (day(v.valid_until) < today(space.timezone, now)) return no("Proposta vencida.");
  const latest = must(await db.from("quote_versions").select("id").eq("workspace_id", ws).eq("quote_id", v.quote_id)
    .order("version", { ascending: false }).limit(1)) as { id: string }[];
  if (latest[0]?.id !== v.id) return no("Há versão mais nova.");
  const quote = must(await db.from("quotes").select("number,billed_by,opportunity_id").eq("workspace_id", ws).eq("id", v.quote_id).single()) as
    { number: number; billed_by: string; opportunity_id: string };
  const opp = must(await db.from("opportunities").select("contact_id,stage_id").eq("workspace_id", ws).eq("id", quote.opportunity_id).single()) as
    { contact_id: string | null; stage_id: string };
  const stage = must(await db.from("funnel_stages").select("kind").eq("workspace_id", ws).eq("id", opp.stage_id).maybeSingle()) as { kind: string } | null;
  if (stage?.kind !== "open") return no("Oportunidade encerrada.");
  if (await opportunityBlocked(db, ws, quote.opportunity_id)) return no("Carteira protegida ou em triagem.");

  const items = publicItems(v.items);
  if (!quote.billed_by?.trim() || !v.delivery_estimate || !items.length
    || items.some((i) => !i.description || i.quantity <= 0 || i.unit_price_cents <= 0)) return no("Dados da proposta incompletos.");
  const costs = must(await db.from("quote_version_costs").select("*").eq("workspace_id", ws).eq("quote_version_id", v.id).maybeSingle()) as
    (Costs & { min_margin_bps?: number | null; needed_by?: unknown; lead_days?: number | null }) | null;
  if (!costs) return no("Versão sem custos.");
  const floor = await marginFloor(db, ws, items, space.commercial_rules.min_margin_bps, costs.min_margin_bps);
  if (!(floor > 0)) return no("Margem mínima não configurada.");
  // bigint pode vir como texto: tudo é convertido antes de somar.
  const numbers = Object.fromEntries(COST_FIELDS.map(([k]) => [k, Number(costs[k])])) as Costs;
  const priced = priceQuote({
    items, freightCents: Number(v.freight_cents), discountCents: Number(v.discount_cents), costs: numbers, minMarginBps: floor,
  });
  if (priced.total !== Number(v.total_cents)) return no("Total gravado não confere com os itens.");
  const reasons = approvalReasons({
    priced, minMarginBps: floor, deliveryEstimate: day(v.delivery_estimate), neededBy: costs.needed_by ? day(costs.needed_by) : null,
    leadDays: costs.lead_days, today: today(space.timezone, new Date(v.created_at)),
  });
  if (reasons.length && !v.margin_approved_by) return no(`Falta aprovação da gestão: ${reasons.join("; ")}.`);

  const contact = opp.contact_id
    ? (must(await db.from("contacts").select("name,phone").eq("workspace_id", ws).eq("id", opp.contact_id).maybeSingle()) as
        { name: string; phone: string | null } | null)
    : null;
  if (!contact?.phone) return no("Contato sem telefone para o envio.");

  const key = `proposal:${v.id}`;
  const spec = { automated: true, fromHour: o.fromHour ?? 9, toHour: o.toHour ?? 18 };
  const previous = must(await db.from("messages").select("id,body,status,conversation_id").eq("workspace_id", ws).eq("idempotency_key", key).maybeSingle()) as
    { id: string; body: string | null; status: string; conversation_id: string } | null;
  const eligibility = () => checkEligibility(db, ws, {
    contactId: opp.contact_id!, template: null, automated: true, marketing: false,
    fromHour: spec.fromHour, toHour: spec.toHour, excludeMessageId: previous?.id, now,
  });

  let messageId: string;
  if (previous) {
    if (["accepted", "sent", "delivered", "read", "recorded"].includes(previous.status)) {
      return { sent: false, reason: "Proposta já enviada.", status: previous.status, messageId: previous.id };
    }
    const secret = /\/p\/([A-Za-z0-9_-]{32})/.exec(previous.body ?? "")?.[1];
    const link = secret
      ? (must(await db.from("proposal_links").select("expires_at,revoked_at").eq("workspace_id", ws).eq("token_hash", sha256(secret)).maybeSingle()) as
          { expires_at: string; revoked_at: string | null } | null)
      : null;
    if (!link || link.revoked_at || new Date(link.expires_at) <= now) return no("Link desta versão expirou ou foi revogado.");
    const refusal = await eligibility();
    if (refusal) return no(refusal.reason);
    messageId = previous.id;
  } else {
    const links = must(await db.from("proposal_links").select("created_at").eq("workspace_id", ws).eq("quote_id", v.quote_id)
      .is("revoked_at", null).gte("created_at", new Date(v.published_at ?? v.created_at).toISOString()).limit(1)) as unknown[];
    if (links.length) return no("Já existe um link gerado para esta versão.");
    const conversation = await findOrCreateConversation(db, ws, { phone: contact.phone, contactId: opp.contact_id });
    const owner = must(await db.from("conversations").select("status,assignee_id").eq("workspace_id", ws).eq("id", conversation.id).single()) as
      { status: string; assignee_id: string | null };
    if (conversation.contact_id !== opp.contact_id) return no("Conversa deste número está ligada a outro contato.");
    if (owner.status !== "open" || owner.assignee_id) return no("Conversa com uma pessoa ou encerrada.");
    // Antes de criar o link: destinatário inelegível não gera link solto.
    const refusal = await eligibility();
    if (refusal) return no(refusal.reason);
    const secret = newToken();
    // Link dura até o fim da validade, no máximo 15 dias.
    const expires = new Date(Math.min(now.getTime() + 15 * 86400_000, Date.parse(`${day(v.valid_until)}T23:59:59-03:00`)));
    must(await db.from("proposal_links").insert({ workspace_id: ws, quote_id: v.quote_id, token_hash: sha256(secret), expires_at: expires.toISOString() }));
    const body = `Olá! Segue a proposta ${quote.number}, versão ${v.version}, da ${space.name}: total ${brl(priced.total)}, válida até ${date(day(v.valid_until))}.\n`
      + `${o.baseUrl ?? appUrl()}/p/${secret}\nPelo link você pode aprovar, pedir revisão ou recusar.`;
    const queued = await queueMessage(db, ws, { conversationId: conversation.id, body, idempotencyKey: key, spec });
    // Outra execução ganhou a corrida: o link que sobrou é revogado.
    if (queued.body !== body) {
      must(await db.from("proposal_links").update({ revoked_at: now.toISOString() }).eq("workspace_id", ws).eq("token_hash", sha256(secret)));
    }
    messageId = queued.id;
  }

  const sent = await dispatch(db, ws, messageId);
  const ok = sent.status === "accepted" || sent.status === "recorded";
  if (!ok) return { sent: false, reason: sent.status_detail ?? "Não enviada.", status: sent.status, messageId };
  if (sent.status === "accepted") await replayStatuses(db, ws, sent.id);
  // Efeitos no CRM uma vez só por versão.
  if (await reserve(db, "proposal_sent", v.id, { ws, now })) {
    const simulated = sent.status === "recorded";
    must(await db.from("activities").insert({
      workspace_id: ws, opportunity_id: quote.opportunity_id, kind: "proposal",
      body: `Proposta ${quote.number} v${v.version} ${simulated ? "SIMULADA (nada foi enviado)" : "enviada"} por WhatsApp para ${contact.name}, válida até ${date(day(v.valid_until))}.`,
    }));
    // Simulação não move o funil nem agenda acompanhamento.
    if (!simulated) {
      await advanceStage(db, db, ws, quote.opportunity_id, "Proposta enviada");
      await startSequence(db, ws, {
        contactId: opp.contact_id!, opportunityId: quote.opportunity_id, automationKind: "proposal_followup", dedupeKey: `proposal:${v.quote_id}`,
      }).catch((e: Error) => console.error("acompanhamento da proposta", e.message));
    }
  }
  return { sent: true, reason: sent.status_detail ?? "Enviada.", status: sent.status, messageId };
}

/** Versões publicadas e ainda válidas que não têm envio registrado. */
export async function pendingProposals(db: SupabaseClient, ws: string, now = new Date()) {
  const rows = must(await db.from("quote_versions").select("id").eq("workspace_id", ws).eq("status", "published")
    .gte("valid_until", new Date(now.getTime() - 86400_000).toISOString().slice(0, 10)).order("created_at", { ascending: false }).limit(20)) as { id: string }[];
  if (!rows.length) return [];
  const done = must(await db.from("messages").select("idempotency_key,status").eq("workspace_id", ws)
    .in("idempotency_key", rows.map((r) => `proposal:${r.id}`))) as { idempotency_key: string; status: string }[];
  const sent = new Set(done.filter((m) => ["accepted", "sent", "delivered", "read", "recorded"].includes(m.status)).map((m) => m.idempotency_key));
  return rows.map((r) => r.id).filter((id) => !sent.has(`proposal:${id}`));
}
