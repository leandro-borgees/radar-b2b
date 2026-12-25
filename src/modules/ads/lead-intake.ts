/** Grava leads já autenticados. workspaceId vem sempre da conexão, nunca do payload. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createOpportunity, upsertCompany, upsertContact } from "@/modules/crm/service";
import type { Origin } from "@/modules/crm/types";
import { recordTouchpoint } from "@/modules/marketing/attribution";
import { classify } from "@/modules/marketing/channels";
import { must } from "@/modules/whatsapp/context";
import { phoneVariants } from "@/modules/whatsapp/conversations";
import { metaToken, type Connection } from "./connections";
import { ProviderError, type Fetch } from "./http";
import { parseMetaLead, leadPerson, type Lead, type LeadgenChange } from "./leads";
import { metaGet } from "./meta";

const FAILED = "Lead de anúncio não importado";
const NAME = { google: "Google Ads", meta: "Meta (Facebook/Instagram)" };

/** Conta que recebeu o lead. `id` só quando não há ambiguidade. */
export type LeadAccount = { id: string; external_account_id?: string };
/** Chaves além de Origin (jsonb): conta, anúncio, grupo e formulário. */
type AdOrigin = Origin & { connection_id?: string; account_id?: string; ad_id?: string; adgroup_id?: string; form_id?: string };

/** Repetível: a reentrega de um lead já processado não faz nada; a de um que falhou completa o que faltou. */
export async function recordLead(admin: SupabaseClient, workspaceId: string, lead: Lead, account?: LeadAccount): Promise<"saved" | "test" | "duplicate"> {
  const provider = `${lead.provider}_lead`;
  const key = `${workspaceId}:${lead.test ? "test:" : ""}${lead.leadId}`;
  const { error } = await admin.from("webhook_events").insert({
    provider, dedupe_key: key, workspace_id: workspaceId,
    payload: { leadId: lead.leadId, formId: lead.formId, test: lead.test }, // sem dados pessoais
  });
  if (error) {
    if (error.code !== "23505") throw new Error(error.message);
    const seen = must(await admin.from("webhook_events").select("processed_at").eq("provider", provider).eq("dedupe_key", key).single());
    if (seen?.processed_at) return "duplicate";
  }
  if (!lead.test) await toCrm(admin, workspaceId, lead, account);
  must(await admin.from("webhook_events").update({ processed_at: new Date().toISOString() }).eq("provider", provider).eq("dedupe_key", key));
  return lead.test ? "test" : "saved";
}

async function findContact(admin: SupabaseClient, ws: string, phone: string | null, email: string | null) {
  const columns = "id,whatsapp_permission,company_id";
  type Row = { id: string; whatsapp_permission: string; company_id?: string | null };
  // Com mais de um cadastro, o descadastrado prevalece.
  const pick = (rows: Row[] | null) => rows?.find((r) => r.whatsapp_permission === "opted_out") ?? rows?.[0];
  if (phone) {
    const rows = must(await admin.from("contacts").select(columns).eq("workspace_id", ws).in("phone", phoneVariants(phone))) as Row[] | null;
    const hit = pick(rows);
    if (hit) return hit;
  }
  if (email) {
    const rows = must(await admin.from("contacts").select(columns).eq("workspace_id", ws)
      .ilike("email", email.replace(/[\\%_]/g, "\\$&"))) as Row[] | null;
    const hit = pick(rows);
    if (hit) return hit;
  }
  return null;
}

/** A Meta não devolve a campanha: ela é reconhecida pelo anúncio já importado nas métricas. */
async function campaignOfAd(admin: SupabaseClient, ws: string, adId: string) {
  const rows = must(await admin.from("ad_metrics").select("campaign_external_id").eq("workspace_id", ws)
    .eq("channel", "instagram").eq("creative_key", adId).limit(1)) as { campaign_external_id: string }[] | null;
  return rows?.[0]?.campaign_external_id ?? null;
}

async function toCrm(admin: SupabaseClient, ws: string, lead: Lead, account?: LeadAccount) {
  const p = leadPerson(lead);
  const company = p.company ? await upsertCompany(admin, ws, { name: p.company, city: p.city }) : null;
  // Contato existente não é alterado. Preencher formulário não autoriza WhatsApp: o novo fica "unknown".
  const found = await findContact(admin, ws, p.phone, p.email);
  const contactId = found?.id ?? (await upsertContact(admin, ws,
    { name: p.name, phone: p.phone, email: p.email, companyId: company?.id ?? null, source: `${lead.provider}_lead_form` })).id;
  const form = lead.formId ? `, formulário ${lead.formId}` : "";
  const campaignId = lead.campaignId ?? (lead.provider === "meta" && lead.adId ? await campaignOfAd(admin, ws, lead.adId) : null);
  // Na Meta o lead não informa se veio do Instagram ou do Facebook; a plataforma não é presumida.
  const origin: AdOrigin = {
    channel: lead.provider === "google" ? "google_ads" : "meta_ads",
    ...(account ? { connection_id: account.id, ...(account.external_account_id ? { account_id: account.external_account_id } : {}) } : {}),
    ...(campaignId ? { campaign_id: campaignId } : {}), ...(lead.adId ? { ad_id: lead.adId } : {}),
    ...(lead.adGroupId ? { adgroup_id: lead.adGroupId } : {}), ...(lead.formId ? { form_id: lead.formId } : {}),
    ...(lead.gclid ? { gclid: lead.gclid } : {}),
  };
  const opportunity = await createOpportunity(admin, ws, {
    title: `Lead de anúncio: ${p.company ?? p.name}`.slice(0, 200),
    signal: "confirmed_interest", signalReason: `Formulário de lead do ${NAME[lead.provider]}${form}`, signalQuality: "high",
    companyId: company?.id ?? found?.company_id ?? null, contactId, inbound: true, dedupeKey: `ad_lead:${lead.provider}:${lead.leadId}`,
    origin,
  });
  if (opportunity.blocked) return; // não ocorre com inbound: conta protegida entra em triagem
  const optedOut = found?.whatsapp_permission === "opted_out";
  must(await admin.from("opportunities").update({
    next_action: optedOut ? "Responder o lead (descadastrado do WhatsApp: não enviar mensagem)" : "Responder o lead do anúncio",
    next_action_at: new Date().toISOString(),
  }).eq("workspace_id", ws).eq("id", opportunity.id).is("next_action", null));
  // A interação entra na oportunidade nova e nas outras ainda abertas do mesmo contato; a origem delas não muda.
  const open = (must(await admin.from("opportunities").select("id,won_at,loss_reason").eq("workspace_id", ws)
    .eq("contact_id", contactId)) ?? []) as { id: string; won_at: string | null; loss_reason: string | null }[];
  const targets = new Set([opportunity.id, ...open.filter((o) => !o.won_at && !o.loss_reason).map((o) => o.id)]);
  for (const opportunityId of targets) {
    await recordTouchpoint(admin, ws, {
      opportunityId, channel: classify(origin) ?? lead.provider, kind: "lead_form", origin,
      dedupeKey: `ad_lead:${lead.provider}:${lead.leadId}:${opportunityId}`,
    });
  }
  const noted = must(await admin.from("activities").select("id").eq("workspace_id", ws)
    .eq("opportunity_id", opportunity.id).eq("kind", "lead_form").limit(1)) as unknown[] | null;
  if (noted?.length) return;
  must(await admin.from("activities").insert({
    workspace_id: ws, opportunity_id: opportunity.id, kind: "lead_form",
    body: [`Respostas do formulário (${NAME[lead.provider]}):`, ...lead.answers.map(([k, v]) => `${k}: ${v}`)]
      .join("\n").slice(0, 4000),
  }));
}

/** Token, permissão ou dado recusado não se resolvem com reentrega; rede, 429, 5xx e banco sim. */
const transient = (e: unknown) => !(e instanceof PermanentError) &&
  !(e instanceof ProviderError && e.status < 500 && e.status !== 429);
class PermanentError extends Error {}

/**
 * O ID da Página é digitado pelo usuário, então não prova posse: o lead só entra no workspace
 * cuja própria conexão consegue lê-lo na Meta. false = pedir reentrega.
 */
export async function ingestMetaLeads(admin: SupabaseClient, changes: LeadgenChange[], f: Fetch = fetch): Promise<boolean> {
  let ok = true;
  for (const change of changes) {
    const connections = (must(await admin.from("connections").select("*").eq("provider", "instagram_ads")
      .in("status", ["pending", "connected", "error"]).eq("config->>pageId", change.pageId)) ?? []) as Connection[];
    let delivered = 0, retry = false;
    for (const conn of connections) {
      try {
        const token = await metaToken(admin, conn).catch((e) => { throw new PermanentError(e instanceof Error ? e.message : "Token indisponível."); });
        const page = await metaGet<{ access_token?: string }>(f, token, change.pageId, { fields: "access_token" });
        if (!page.access_token) throw new PermanentError("Sem acesso à Página. Use \"Autorizar com leads\".");
        const body = await metaGet(f, page.access_token, change.leadgenId, { fields: "id,created_time,ad_id,form_id,field_data" });
        const lead = parseMetaLead(body);
        if (lead?.leadId !== change.leadgenId) throw new PermanentError("A Meta devolveu um lead diferente do pedido.");
        // Mesma Página em duas contas do workspace: não dá para saber qual anunciou.
        const sole = connections.filter((c) => c.workspace_id === conn.workspace_id).length === 1;
        await recordLead(admin, conn.workspace_id, lead,
          sole ? { id: conn.id, external_account_id: conn.external_account_id } : undefined);
        delivered++;
        await admin.from("connections").update({ last_error: null })
          .eq("workspace_id", conn.workspace_id).eq("id", conn.id).like("last_error", `${FAILED}%`);
      } catch (e) {
        retry ||= transient(e);
        const detail = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        await admin.from("connections").update({ last_error: `${FAILED}: ${detail}` })
          .eq("workspace_id", conn.workspace_id).eq("id", conn.id);
      }
    }
    if (retry || (connections.length && !delivered)) ok = false;
  }
  return ok;
}
