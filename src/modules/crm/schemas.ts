import { z } from "zod";
import { phoneE164 } from "@/lib/format";
import { ROLES } from "@/lib/roles";
import { CHANNELS } from "./util";

const blank = (v: unknown) => (typeof v === "string" && !v.trim() ? undefined : v);
const opt = <T extends z.ZodType>(s: T) => z.preprocess(blank, s.optional());
const text = (max: number) => z.string().trim().max(max);
const required = (label: string, max = 200) => z.string({ error: `Informe ${label}.` }).trim().min(1, `Informe ${label}.`).max(max);
export const uuid = z.uuid("Identificador inválido.");
const day = z.iso.date("Data inválida.");
const phone = z.string().transform((v, ctx) => {
  const p = phoneE164(v);
  if (!p) { ctx.addIssue({ code: "custom", message: "Telefone inválido: informe DDD e número." }); return z.NEVER; }
  return p;
});
const documentNumber = z.string().transform((v) => v.replace(/\D/g, ""))
  .refine((v) => v.length === 11 || v.length === 14, "Documento deve ter 11 (CPF) ou 14 (CNPJ) dígitos.");
const domain = z.string().trim().toLowerCase().transform((v) => v.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0])
  .refine((v) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(v), "Domínio inválido.");
export const aliasList = z.preprocess((v) => String(v ?? "").split(/[;\n]/).map((s) => s.trim()).filter(Boolean),
  z.array(text(120)).max(30));

export const companySchema = z.object({
  name: required("o nome da empresa"), document: opt(documentNumber), domain: opt(domain),
  city: opt(text(80)), state: opt(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "UF deve ter 2 letras.")),
  aliases: aliasList,
});
export const contactSchema = z.object({
  name: required("o nome do contato"), job_title: opt(text(80)), email: opt(z.email("E-mail inválido.")),
  phone: opt(phone), source: required("a origem do contato", 120), company_id: opt(uuid),
});
export const permissionSchema = z.object({
  permission: z.enum(["unknown", "transactional", "marketing", "opted_out"]),
  permission_source: required("a origem da permissão ou do descadastro", 200),
});
export const opportunitySchema = z.object({
  title: required("o título"), signal: z.enum(["observed_participation", "public_request", "confirmed_interest", "quote_received"]),
  signal_reason: required("o motivo do sinal", 500), signal_quality: z.enum(["low", "medium", "high"]),
  channel: z.enum(CHANNELS), company_id: opt(uuid), contact_id: opt(uuid),
  desired_delivery: opt(day), approach_by: opt(day), inbound: opt(z.literal("on")),
});
export const detailSchema = z.object({
  title: required("o título"), owner_id: opt(uuid), contact_id: opt(uuid), desired_delivery: opt(day), approach_by: opt(day),
  next_action: opt(text(300)), next_action_at: opt(z.string()),
});
export const viabilitySchema = z.object({
  verdict: z.enum(["Viável", "Viável com ressalvas", "Inviável"]),
  justification: z.string().trim().min(10, "Justifique a viabilidade (mínimo de 10 caracteres).").max(1000),
});
export const logSchema = z.object({
  kind: z.enum(["contact_manual", "return_manual", "note"]), body: required("o que aconteceu", 2000),
  next_action: opt(text(300)), next_action_at: opt(z.string()),
});
export const protectedSchema = z.object({
  company_name: required("o nome da conta"), document: opt(documentNumber), domain: opt(domain),
  aliases: aliasList, rules: opt(text(1000)), partner_id: opt(uuid),
});
export const exceptionSchema = z.object({
  company_id: uuid, justification: z.string().trim().min(10, "Justificativa com no mínimo 10 caracteres.").max(1000),
  days: z.coerce.number().int().min(1, "Validade mínima de 1 dia.").max(365),
});
export const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("E-mail inválido.")), role: z.enum(ROLES),
  partner_id: opt(uuid), days: z.coerce.number().int().min(1).max(30),
}).refine((v) => (v.role === "partner") === !!v.partner_id, "Selecione o parceiro somente para o papel de parceiro.");
const days = z.coerce.number().int().min(0).max(365);
export const rulesSchema = z.object({
  min_margin_percent: z.coerce.number().min(0).max(99),
  fee_percent: z.coerce.number().min(0).max(99).default(0),
  quote_days: days, art_days: days, supply_days: days, personalization_days: days, shipping_days: days, buffer_days: days,
});
export const brandSchema = z.object({
  display_name: text(80), primary_color: z.union([z.literal(""), z.string().regex(/^#[0-9a-fA-F]{6}$/, "Cor no formato #RRGGBB.")]),
  logo_url: z.union([z.literal(""), z.url({ protocol: /^https$/, message: "Logo deve ser um endereço https." })]),
  contact_email: z.union([z.literal(""), z.email("E-mail inválido.")]), contact_phone: text(30), website: text(120),
  tax_note: text(200).default(""),
});
