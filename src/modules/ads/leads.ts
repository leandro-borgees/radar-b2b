/**
 * Formulários de lead (Google Ads e Meta Lead Ads): regras puras, sem banco.
 * Formatos: developers.google.com/google-ads/webhook/docs/implementation e
 * developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving.
 */
import { createHmac } from "node:crypto";
import { env } from "@/lib/env";
import { phoneE164 } from "@/lib/format";

/** Permissões extras, pedidas só em "Autorizar com leads": não entram na verificação da conta. */
export const META_LEAD_SCOPES = ["leads_retrieval", "pages_show_list", "pages_read_engagement", "pages_manage_metadata", "pages_manage_ads"];

export type Lead = {
  provider: "google" | "meta"; leadId: string; formId: string | null; campaignId: string | null;
  gclid: string | null; adId: string | null; adGroupId: string | null; test: boolean;
  /** Chaves em minúsculas (full_name, email, ...). */
  fields: Record<string, string>;
  answers: [string, string][];
};

/** Chave do webhook do Google derivada da chave do app: nada a guardar; trocar a versão gera outra. */
export function googleLeadKey(connectionId: string, version: string | undefined) {
  return createHmac("sha256", Buffer.from(env("APP_ENCRYPTION_KEY"), "base64"))
    .update(`google-lead-form:${connectionId}:${version ?? ""}`).digest("base64url").slice(0, 32);
}

/** IDs de 64 bits perderiam precisão no JSON.parse: viram texto antes. */
export function parseJson(raw: string): unknown {
  return JSON.parse(raw.replace(/"(lead_id|leadgen_id|page_id|form_id|campaign_id|ad_id|adgroup_id|creative_id|asset_group_id)"(\s*:\s*)(\d{15,})/g, '"$1"$2"$3"'));
}

/* eslint-disable @typescript-eslint/no-explicit-any -- payload externo, validado campo a campo */
const str = (v: any): string | null =>
  typeof v === "number" ? String(v) : typeof v === "string" && v.trim() ? v.trim() : null;
const list = (v: any): any[] => (Array.isArray(v) ? v : []);

function collect(entries: [string | null, string | null, string | null][]) {
  const fields: Record<string, string> = {};
  const answers: [string, string][] = [];
  for (const [key, label, value] of entries) {
    if (!key || !value) continue;
    fields[key.toLowerCase()] = value.slice(0, 500);
    answers.push([(label ?? key).slice(0, 120), value.slice(0, 500)]);
  }
  return { fields, answers: answers.slice(0, 40) };
}

export function parseGoogleLead(body: any): Lead | null {
  const leadId = str(body?.lead_id);
  if (!leadId) return null;
  return {
    provider: "google", leadId: leadId.slice(0, 200), formId: str(body.form_id), campaignId: str(body.campaign_id),
    gclid: str(body.gcl_id), adId: str(body.creative_id), adGroupId: str(body.adgroup_id), test: body.is_test === true,
    ...collect(list(body.user_column_data).map((c) => [str(c?.column_id), str(c?.column_name), str(c?.string_value)])),
  };
}

export type LeadgenChange = { leadgenId: string; pageId: string };

export function parseMetaWebhook(payload: any): LeadgenChange[] {
  if (payload?.object !== "page") return [];
  const out: LeadgenChange[] = [];
  for (const entry of list(payload.entry)) for (const change of list(entry?.changes)) {
    if (change?.field !== "leadgen") continue;
    const leadgenId = str(change.value?.leadgen_id), pageId = str(change.value?.page_id) ?? str(entry.id);
    // Entram no caminho da chamada à Graph API: só dígitos.
    if (leadgenId && pageId && /^\d+$/.test(leadgenId) && /^\d+$/.test(pageId)) out.push({ leadgenId, pageId });
  }
  return out;
}

export function parseMetaLead(body: any): Lead | null {
  const leadId = str(body?.id);
  if (!leadId) return null;
  const data = collect(list(body.field_data).map((f) =>
    [str(f?.name), null, list(f?.values).map(str).filter(Boolean).join(", ") || null]));
  return {
    provider: "meta", leadId, formId: str(body.form_id), campaignId: null, gclid: null, adId: str(body.ad_id), adGroupId: null,
    // A ferramenta de teste da Meta preenche os campos com "<test lead: ...>".
    test: Object.values(data.fields).some((v) => v.startsWith("<test lead:")),
    ...data,
  };
}

/** Nomes exatos aceitos por campo, em inglês e nas variações em português (IDs personalizados na Meta). */
const ALIASES = {
  name: ["full_name", "nome_completo", "nome"], first: ["first_name"], last: ["last_name", "sobrenome"],
  phone: ["phone_number", "work_phone", "work_phone_number", "telefone", "numero_de_telefone", "celular", "whatsapp"],
  email: ["email", "work_email", "e_mail"], company: ["company_name", "nome_da_empresa", "empresa"], city: ["city", "cidade"],
};
const plain = (key: string) => key.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

export function leadPerson(lead: Lead) {
  const f = Object.fromEntries(Object.entries(lead.fields).map(([k, v]) => [plain(k), v]));
  const get = (field: keyof typeof ALIASES) => ALIASES[field].map((k) => f[k]).find(Boolean) ?? "";
  const rawPhone = get("phone");
  const digits = rawPhone.replace(/\D/g, "");
  const phone = rawPhone.startsWith("+") && digits.length >= 8 && digits.length <= 15 ? digits : phoneE164(rawPhone);
  const email = get("email").toLowerCase() || null;
  const company = get("company").slice(0, 160);
  const name = (get("name") || [get("first"), get("last")].filter(Boolean).join(" ") || email || "Lead de anúncio").slice(0, 120);
  return { name, phone, email, company: company.length >= 2 ? company : null, city: get("city").slice(0, 80) || undefined };
}
