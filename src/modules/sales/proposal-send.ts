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
import { loadContext } from "@/modules/cadence/context";
import type { EmailProvider } from "@/modules/cadence/provider";
import { sendDraft } from "@/modules/cadence/send";
import { draftBlock, type Draft } from "@/modules/cadence/service";
import { loadEmailSettings } from "@/modules/cadence/settings";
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
  return { autoSend: p.auto_send === true, email: p.email === true };
}

const MAIL_DONE = ["sent", "replied", "bounced", "failed", "done_manual", "discarded"];

export type ProposalOutcome = { sent: boolean; reason: string; status?: string; messageId?: string };

type Version = {
  id: string; quote_id: string; version: number; status: string; items: unknown; freight_cents: number; discount_cents: number;
  total_cents: number; delivery_estimate: string | null; valid_until: string; supply_confirmed: boolean;
  margin_approved_by: string | null; published_at: string | null; created_at: string;
};

export async function autoSendProposal(db: SupabaseClient, ws: string, versionId: string,
  o: { baseUrl?: string; now?: Date; fromHour?: number; toHour?: number; emailProvider?: EmailProvider | null } = {}): Promise<ProposalOutcome> {
  const now = o.now ?? new Date();
  const no = (reason: string): ProposalOutcome => ({ sent: false, reason });
  const settings = must(await db.from("radar_settings").select("channels,automations_paused").eq("workspace_id", ws).maybeSingle()) as
    { channels: unknown; automations_paused: boolean } | null;
  const policy = parseProposalPolicy(settings?.channels);
  if (!policy.autoSend) return no("Envio automático de proposta desligado.");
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
    (Costs & { min_margin_bps?: number | null; needed_by?: unknown; lead_days?: number | null; pending_costs?: string[] | null }) | null;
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
    leadDays: costs.lead_days, today: today(space.timezone, new Date(v.created_at)), pending: costs.pending_costs,
  });
  if (reasons.length && !v.margin_approved_by) return no(`Falta aprovação da gestão: ${reasons.join("; ")}.`);

  const contact = opp.contact_id
    ? (must(await db.from("contacts").select("name,phone").eq("workspace_id", ws).eq("id", opp.contact_id).maybeSingle()) as
        { name: string; phone: string | null } | null)
    : null;

  const key = `proposal:${v.id}`;
  const mail = () => byEmail(db, ws, {
    key, versionId: v.id, quoteId: v.quote_id, opportunityId: quote.opportunity_id, contactId: opp.contact_id!, contactName: contact!.name,
    number: quote.number, version: v.version, workspaceName: space.name, total: priced.total, validUntil: day(v.valid_until),
    since: v.published_at ?? v.created_at, baseUrl: o.baseUrl, now, provider: o.emailProvider,
  });
  const byMail = must(await db.from("outreach_messages").select("id").eq("workspace_id", ws).eq("idempotency_key", key).maybeSingle());
  // Começou por e-mail, termina por e-mail: nunca pelos dois canais.
  if (byMail) return policy.email ? mail() : no("Envio de proposta por e-mail desligado.");

  const spec = { automated: true, fromHour: o.fromHour ?? 9, toHour: o.toHour ?? 18 };
  const previous = must(await db.from("messages").select("id,body,status,conversation_id").eq("workspace_id", ws).eq("idempotency_key", key).maybeSingle()) as
    { id: string; body: string | null; status: string; conversation_id: string } | null;
  if (!contact?.phone && !previous) return contact && policy.email ? mail() : no("Contato sem telefone para o envio.");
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
    const conversation = await findOrCreateConversation(db, ws, { phone: contact!.phone!, contactId: opp.contact_id });
    const owner = must(await db.from("conversations").select("status,assignee_id").eq("workspace_id", ws).eq("id", conversation.id).single()) as
      { status: string; assignee_id: string | null };
    if (conversation.contact_id !== opp.contact_id) return no("Conversa deste número está ligada a outro contato.");
    if (owner.status !== "open" || owner.assignee_id) return no("Conversa com uma pessoa ou encerrada.");
    // Antes de criar o link: destinatário inelegível não gera link solto.
    const refusal = await eligibility();
    // Recusa que não passa sozinha (sem permissão, fora da janela): tenta o e-mail, se a política permitir.
    if (refusal) return !refusal.temporary && policy.email ? mail() : no(refusal.reason);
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
      body: `Proposta ${quote.number} v${v.version} ${simulated ? "SIMULADA (nada foi enviado)" : "enviada"} por WhatsApp para ${contact!.name}, válida até ${date(day(v.valid_until))}.`,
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

type MailProposal = {
  key: string; versionId: string; quoteId: string; opportunityId: string; contactId: string; contactName: string; number: number; version: number;
  workspaceName: string; total: number; validUntil: string; since: string; baseUrl?: string; now: Date; provider?: EmailProvider | null;
};

/**
 * Proposta por e-mail: só com relação prévia de fato (a pessoa procurou a empresa ou já comprou),
 * pelo mesmo ponto de envio das cadências (supressão, descadastro, janela, limites e simulação).
 */
async function byEmail(db: SupabaseClient, ws: string, p: MailProposal): Promise<ProposalOutcome> {
  const no = (reason: string): ProposalOutcome => ({ sent: false, reason });
  const { email } = await loadEmailSettings(db, ws);
  if (email.mode !== "auto") return no("Envio automático de e-mail desligado.");
  const ctx = await loadContext(db, ws, p.opportunityId, p.contactId);
  const bought = ctx.opp.company_id
    ? (must(await db.from("past_orders").select("id").eq("workspace_id", ws).eq("company_id", ctx.opp.company_id).limit(1)) as unknown[]).length > 0
    : false;
  if (!ctx.inbound && !bought) return no("Sem relação prévia com este contato: envie a proposta por uma pessoa.");
  const busy = must(await db.from("conversations").select("id").eq("workspace_id", ws).eq("contact_id", p.contactId)
    .not("assignee_id", "is", null).neq("status", "closed").limit(1)) as unknown[];
  if (busy.length) return no("Conversa com uma pessoa.");

  const find = async () => must(await db.from("outreach_messages").select("id,status,body").eq("workspace_id", ws).eq("idempotency_key", p.key).maybeSingle()) as
    { id: string; status: string; body: string } | null;
  let row = await find();
  if (row && MAIL_DONE.includes(row.status)) return { sent: false, reason: "Proposta já enviada ou tratada por e-mail.", status: row.status, messageId: row.id };
  if (row) {
    const secret = /\/p\/([A-Za-z0-9_-]{32})/.exec(row.body)?.[1];
    const link = secret
      ? (must(await db.from("proposal_links").select("expires_at,revoked_at").eq("workspace_id", ws).eq("token_hash", sha256(secret)).maybeSingle()) as
          { expires_at: string; revoked_at: string | null } | null)
      : null;
    if (!link || link.revoked_at || new Date(link.expires_at) <= p.now) return no("Link desta versão expirou ou foi revogado.");
  } else {
    const links = must(await db.from("proposal_links").select("created_at").eq("workspace_id", ws).eq("quote_id", p.quoteId)
      .is("revoked_at", null).gte("created_at", new Date(p.since).toISOString()).limit(1)) as unknown[];
    if (links.length) return no("Já existe um link gerado para esta versão.");
    const secret = newToken();
    const draft = {
      enrollment_id: null, opportunity_id: p.opportunityId, contact_id: p.contactId, channel: "email", status: "draft",
      context: { purpose: "proposal", quote_version_id: p.versionId }, idempotency_key: p.key,
    };
    // Recusa de cadastro ou supressão antes de criar o link.
    const check = await draftBlock(db, ws, { ...draft, id: "" } as Draft, { provider: { allowsCold: true }, now: p.now });
    if (check.block !== null) return no(check.block);
    const expires = new Date(Math.min(p.now.getTime() + 15 * 86400_000, Date.parse(`${p.validUntil}T23:59:59-03:00`)));
    must(await db.from("proposal_links").insert({ workspace_id: ws, quote_id: p.quoteId, token_hash: sha256(secret), expires_at: expires.toISOString() }));
    const body = `Olá! Segue a proposta ${p.number}, versão ${p.version}, da ${p.workspaceName}: total ${brl(p.total)}, válida até ${date(p.validUntil)}.\n`
      + `${p.baseUrl ?? appUrl()}/p/${secret}\nPelo link você pode aprovar, pedir revisão ou recusar.`;
    const saved = await db.from("outreach_messages").insert({ ...draft, workspace_id: ws, subject: `Proposta ${p.number} - ${p.workspaceName}`, body });
    if (saved.error) {
      // Outra execução ganhou a corrida: o link que sobrou é revogado.
      must(await db.from("proposal_links").update({ revoked_at: p.now.toISOString() }).eq("workspace_id", ws).eq("token_hash", sha256(secret)));
      if (saved.error.code !== "23505") throw new Error(saved.error.message);
    }
    row = (await find())!;
  }

  const r = await sendDraft(db, ws, row.id, { provider: p.provider, now: p.now, auto: true });
  if (r.status !== "sent" && r.status !== "simulated") return { sent: false, reason: r.reason ?? "Não enviada.", status: r.status, messageId: row.id };
  const simulated = r.status === "simulated";
  if (await reserve(db, "proposal_sent", p.versionId, { ws, now: p.now })) {
    must(await db.from("activities").insert({
      workspace_id: ws, opportunity_id: p.opportunityId, kind: "proposal",
      body: `Proposta ${p.number} v${p.version} ${simulated ? "SIMULADA (nada foi enviado)" : "enviada"} por e-mail para ${p.contactName}, válida até ${date(p.validUntil)}.`,
    }));
    if (!simulated) await advanceStage(db, db, ws, p.opportunityId, "Proposta enviada");
  }
  return { sent: true, reason: simulated ? "E-mail simulado (nada saiu)." : "Enviada por e-mail.", status: r.status, messageId: row.id };
}

/** Versões publicadas e ainda válidas que não têm envio registrado. */
export async function pendingProposals(db: SupabaseClient, ws: string, now = new Date()) {
  const rows = must(await db.from("quote_versions").select("id").eq("workspace_id", ws).eq("status", "published")
    .gte("valid_until", new Date(now.getTime() - 86400_000).toISOString().slice(0, 10)).order("created_at", { ascending: false }).limit(20)) as { id: string }[];
  if (!rows.length) return [];
  const done = must(await db.from("messages").select("idempotency_key,status").eq("workspace_id", ws)
    .in("idempotency_key", rows.map((r) => `proposal:${r.id}`))) as { idempotency_key: string; status: string }[];
  const mailed = must(await db.from("outreach_messages").select("idempotency_key,status").eq("workspace_id", ws)
    .in("idempotency_key", rows.map((r) => `proposal:${r.id}`))) as { idempotency_key: string; status: string }[];
  const sent = new Set([
    ...done.filter((m) => ["accepted", "sent", "delivered", "read", "recorded"].includes(m.status)),
    ...mailed.filter((m) => MAIL_DONE.includes(m.status)),
  ].map((m) => m.idempotency_key));
  return rows.map((r) => r.id).filter((id) => !sent.has(`proposal:${id}`));
}
