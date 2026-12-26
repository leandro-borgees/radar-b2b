/**
 * Captura pública e entrega. Baixar não é consentimento para ofertas: só a caixa marcada registra a
 * permissão no contato (nunca sobre descadastro ou supressão) e abre a tarefa de acompanhamento.
 * O formulário é anônimo e não prova a posse do telefone: nada é enviado daqui.
 */
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { phoneE164, today } from "@/lib/format";
import { contactBlock, type Suppression } from "@/modules/cadence/eligibility";
import { rescore } from "@/modules/scoring/service";
import { createOpportunity, upsertCompany, upsertContact } from "@/modules/crm/service";
import { suppressionValues } from "@/modules/contacts/suppression";
import { parseOrigin } from "@/modules/site/origin";
import type { MaterialContent } from "./templates";

export const LINK_DAYS = 7;
const schema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,40}$/),
  material: z.string().regex(/^[a-z0-9-]{2,80}$/),
  idempotency_key: z.string().uuid(),
  name: z.string().trim().min(2, "Informe seu nome.").max(120),
  company: z.string().trim().max(160).optional().default(""),
  email: z.union([z.literal(""), z.email("E-mail inválido.").max(200)]).optional().default(""),
  phone: z.string().trim().max(30).transform((v, ctx) => {
    const phone = phoneE164(v);
    if (!phone) ctx.addIssue({ code: "custom", message: "WhatsApp inválido: inclua o DDD." });
    return phone ?? "";
  }),
});
const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

export async function publicMaterial(db: SupabaseClient, ws: { id: string; timezone: string }, slug: string, now = new Date()) {
  const m = must(await db.from("materials").select("id,slug,title,content,expires_on").eq("workspace_id", ws.id)
    .eq("slug", slug).eq("status", "published").maybeSingle()) as
    { id: string; slug: string; title: string; content: MaterialContent; expires_on: string | null } | null;
  return m && (!m.expires_on || String(new Date(m.expires_on).toISOString()).slice(0, 10) >= today(ws.timezone, now)) ? m : null;
}

/**
 * Soma uma visita à página de captura (agregado por dia, sem identificar ninguém). Robô óbvio é contado à parte
 * (0061): visitas é a estimativa de pessoas, não uma identificação.
 */
export async function countVisit(db: SupabaseClient, ws: string, slug: string, now = new Date(), robot = false) {
  const space = must(await db.from("workspaces").select("id,timezone").eq("id", ws).single()) as { id: string; timezone: string };
  const material = await publicMaterial(db, space, slug, now);
  if (!material) return;
  const visit = { p_ws: ws, p_material: material.id, p_slug: material.slug, p_day: today(space.timezone, now) };
  const r = await db.rpc("count_material_visit", robot ? { ...visit, p_robot: true } : visit);
  // Sem a migração 0046 a função não existe: a medição só não acontece.
  if (r.error && r.error.code !== "PGRST202" && !/function .*count_material_visit.* does not exist/i.test(r.error.message)) throw new Error(r.error.message);
}

export type Captured = { token: string } | { error: string; status: number };

export async function submitCapture(db: SupabaseClient, fields: Record<string, string>, now = new Date()): Promise<Captured> {
  const parsed = schema.safeParse(fields);
  if (!parsed.success) return { error: parsed.error.issues[0].message, status: 400 };
  const input = parsed.data;
  const ws = must(await db.from("workspaces").select("id,timezone").eq("slug", input.slug).maybeSingle()) as { id: string; timezone: string } | null;
  const material = ws && await publicMaterial(db, ws, input.material, now);
  if (!ws || !material) return { error: "Este material não está mais disponível.", status: 404 };
  const token = randomBytes(24).toString("base64url");
  const link = { token_hash: sha256(token), token_expires_at: new Date(now.getTime() + LINK_DAYS * 86_400_000).toISOString() };

  const { data: allowed, error } = await db.rpc("hit_rate_limit",
    { p_bucket: `material-phone:${ws.id}:${sha256(input.phone)}`, p_max: 5, p_window_seconds: 3600 });
  if (error) throw new Error(error.message);
  if (!allowed) return { error: "Muitos pedidos seguidos. Tente novamente mais tarde.", status: 429 };

  // Envio repetido do mesmo formulário só renova o link.
  const again = must(await db.from("material_downloads").update(link).eq("workspace_id", ws.id)
    .eq("idempotency_key", input.idempotency_key).eq("material_id", material.id).select("id")) as unknown[];
  if (again.length) return { token };

  // Nome, telefone e empresa de contato existente não mudam por um formulário anônimo (só a caixa de ofertas, abaixo).
  const contact = await upsertContact(db, ws.id, { name: input.name, phone: input.phone, email: input.email || null, source: "material do site" });
  const saved = must(await db.from("contacts").select("company_id,email,phone,whatsapp_permission").eq("workspace_id", ws.id).eq("id", contact.id).single()) as
    { company_id: string | null; email: string | null; phone: string | null; whatsapp_permission: string };
  let companyId = saved.company_id;
  if (contact.created && input.company) {
    companyId = (await upsertCompany(db, ws.id, { name: input.company })).id;
    must(await db.from("contacts").update({ company_id: companyId }).eq("workspace_id", ws.id).eq("id", contact.id));
  }
  const values = [saved.email && suppressionValues("email", saved.email), saved.phone && suppressionValues("phone", saved.phone)].flatMap((v) => v || []);
  const suppressions = values.length
    ? must(await db.from("suppressions").select("channel,value").eq("workspace_id", ws.id).in("value", values)) as Suppression[] : [];

  let opportunityId: string | null = null;
  // Quem pediu descadastro recebe o arquivo que pediu, sem virar acompanhamento comercial.
  const blocked = !!contactBlock(saved, suppressions);
  const optIn = fields.marketing === "on" && !blocked;
  if (!blocked) {
    const stages = new Set((must(await db.from("funnel_stages").select("id").eq("workspace_id", ws.id).eq("kind", "open")) as { id: string }[]).map((s) => s.id));
    const open = (must(await db.from("opportunities").select("id,stage_id").eq("workspace_id", ws.id).eq("contact_id", contact.id).limit(50)) as
      { id: string; stage_id: string }[]).find((o) => stages.has(o.stage_id));
    if (open) opportunityId = open.id;
    else {
      // Oportunidade encerrada não é reaproveitada: o número de anteriores distingue o novo pedido.
      const before = must(await db.from("opportunities").select("id").eq("workspace_id", ws.id).like("dedupe_key", `material:${contact.id}:%`)) as unknown[];
      const made = await createOpportunity(db, ws.id, {
        title: `Material: ${material.title} (${input.company || input.name})`.slice(0, 200), signal: "confirmed_interest",
        signalReason: `Pediu o material "${material.title}" no site`, signalQuality: "low", companyId, contactId: contact.id,
        origin: parseOrigin(fields), dedupeKey: `material:${contact.id}:${before.length}`,
      });
      if (!made.blocked) opportunityId = made.id;
    }
  }
  // Antes de registrar o download: o envio repetido volta cedo e não refaria o que falhasse depois.
  if (optIn) {
    must(await db.from("contacts").update({
      whatsapp_permission: "marketing", permission_source: "material do site (caixa de ofertas marcada; telefone não verificado)",
      permission_at: now.toISOString(),
    }).eq("workspace_id", ws.id).eq("id", contact.id).in("whatsapp_permission", ["unknown", "transactional"]));
  }
  if (opportunityId) {
    // Score com as razões de cada critério (score_detail); falha no cálculo não impede a entrega.
    await rescore(db, ws.id, [opportunityId]);
    if (optIn) {
      // Sem nome da pessoa no título: o vínculo é a oportunidade. Uma tarefa por oportunidade.
      const task = await db.from("tasks").insert({
        workspace_id: ws.id, opportunity_id: opportunityId, dedupe_key: `material-followup:${opportunityId}`,
        title: `Acompanhar quem pediu o material "${material.title}" (aceitou receber ofertas)`.slice(0, 200),
        due_at: new Date(now.getTime() + 86_400_000).toISOString(),
      });
      if (task.error && task.error.code !== "23505") console.error("follow-up do material", task.error.message);
    }
  }
  const inserted = await db.from("material_downloads").insert({
    workspace_id: ws.id, material_id: material.id, slug: material.slug, contact_id: contact.id, opportunity_id: opportunityId,
    idempotency_key: input.idempotency_key, origin: parseOrigin(fields), marketing_opt_in: fields.marketing === "on", ...link,
  });
  if (inserted.error) {
    if (inserted.error.code !== "23505") throw new Error(inserted.error.message);
    must(await db.from("material_downloads").update(link).eq("workspace_id", ws.id).eq("idempotency_key", input.idempotency_key));
  }
  return { token };
}

/** Confere validade, revogação e versão no momento do download. */
/** `robot`: o arquivo é entregue, mas não conta como entrega a uma pessoa (verificadores de link). */
export async function deliver(db: SupabaseClient, token: string, now = new Date(), robot = false) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
  const row = must(await db.from("material_downloads").select("id,workspace_id,material_id,token_expires_at,delivered_at")
    .eq("token_hash", sha256(token)).maybeSingle()) as
    { id: string; workspace_id: string; material_id: string; token_expires_at: string; delivered_at: string | null } | null;
  if (!row || new Date(row.token_expires_at) < now) return null;
  const ws = must(await db.from("workspaces").select("id,timezone").eq("id", row.workspace_id).single()) as { id: string; timezone: string };
  const own = must(await db.from("materials").select("slug").eq("workspace_id", ws.id).eq("id", row.material_id).single()) as { slug: string };
  const material = await publicMaterial(db, ws, own.slug, now);
  if (material?.id !== row.material_id) return null;
  if (!row.delivered_at && !robot) {
    must(await db.from("material_downloads").update({ delivered_at: now.toISOString() }).eq("workspace_id", ws.id).eq("id", row.id));
  }
  return { ...material, workspaceId: ws.id };
}
