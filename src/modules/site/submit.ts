import { randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { today } from "@/lib/format";
import { createOpportunity, upsertCompany, upsertContact } from "@/modules/crm/service";
import { recordTouchpoint } from "@/modules/marketing/attribution";
import { classify } from "@/modules/marketing/channels";
import { inspectUpload, isUploadPath } from "@/modules/sales/direct-upload";
import { MB, readUpload, safeName, storagePath, type Mime, type Upload } from "@/modules/sales/files";
import { publishedProduct } from "./data";
import { checkAgainstPublished, quoteSchema, type QuoteInput } from "./form";
import { kitLine, publicKit } from "./kit";
import { FORM_FIELDS, movedSlug, recordLandingEvent, resolveArm } from "./landing";
import { parseOrigin } from "./origin";

export const PUBLIC_UPLOAD_LIMIT = 8 * MB;
export type Submitted = { protocol: string; ref: string; whatsapp: string | null } | { error: string; status: number };

const protocolFor = (timezone: string) =>
  `${today(timezone).replace(/-/g, "").slice(2)}-${String(randomInt(1_000_000)).padStart(6, "0")}`;

/** Grava o pedido e só depois liga ao CRM: falha no CRM não perde a cotação. */
export async function submitQuote(db: SupabaseClient, fields: Record<string, string>, file: File | null): Promise<Submitted> {
  const parsed = quoteSchema.safeParse(fields);
  if (!parsed.success) return { error: parsed.error.issues[0].message, status: 400 };
  const input = parsed.data;
  const { data: ws } = await db.from("workspaces").select("id,brand,timezone").eq("slug", input.slug).maybeSingle();
  if (!ws) return { error: "Site não encontrado.", status: 404 };
  const whatsapp = String((ws.brand as Record<string, string>)?.whatsapp ?? "") || null;

  const replay = async () => {
    const { data } = await db.from("quote_requests").select("protocol,public_ref")
      .eq("workspace_id", ws.id).eq("idempotency_key", input.idempotency_key).maybeSingle();
    return data;
  };
  const previous = await replay();
  if (previous) return { protocol: previous.protocol, ref: previous.public_ref, whatsapp };

  const { data: allowed, error: limitError } = await db.rpc("hit_rate_limit",
    { p_bucket: `quote-phone:${ws.id}:${sha256(input.phone)}`, p_max: 5, p_window_seconds: 3600 });
  if (limitError) throw new Error(limitError.message);
  if (!allowed) return { error: "Muitos pedidos seguidos. Tente novamente mais tarde.", status: 429 };

  if (input.needed_by && input.needed_by < today(ws.timezone)) return { error: "O prazo não pode estar no passado.", status: 400 };
  const product = input.product ? await publishedProduct(ws.id, input.product) : null;
  if (input.product && !product) return { error: "Este produto não está mais disponível.", status: 400 };
  if (input.page) {
    const { data: page } = await db.from("landing_pages").select("id").eq("workspace_id", ws.id)
      .eq("slug", input.page).eq("published", true).maybeSingle();
    // Página no ar sempre vence; só sem ela o endereço antigo leva ao novo.
    const moved = page ? null : await movedSlug(db, ws.id, input.page);
    if (moved) input.page = moved;
    else if (!page) return { error: "Esta página não está mais disponível.", status: 400 };
  }
  // Qual página, variante e versão geraram o pedido são decididas aqui, não pelo que o formulário diz.
  // Falha na leitura não derruba o pedido.
  const arm = input.page
    ? await resolveArm(db, ws.id, input.page, fields.radar_visitor, fields.page_variant)
      .catch((e) => (console.error("variante da página", e instanceof Error ? e.message : e), null))
    : null;
  const form = arm?.content.form;
  // Campo que a página não pede não é guardado (minimização).
  for (const key of ["company", "quantity", "city", "needed_by", "description", "document"] as const) {
    if (form?.[key] === "hidden") input[key] = "";
  }
  if (form?.attachment === "hidden") {
    file = null;
    fields = { ...fields, attachment_path: "" };
  }
  const pageValues = new Array<string>();
  // Formulário aberto antes de uma publicação não é recusado por exigência que ele não mostrava.
  const stale = !!fields.page_version && !!arm?.versionId && fields.page_version !== arm.versionId;
  if (form && !stale) {
    const missing = (["company", "quantity", "city", "needed_by", "description"] as const)
      .find((k) => form[k] === "required" && !input[k].trim());
    if (missing) return { error: `Preencha "${FORM_FIELDS[missing]}".`, status: 400 };
  }
  if (form?.custom.length) {
    const own = checkAgainstPublished({ variants: [], custom_fields: stale ? form.custom.map((f) => ({ ...f, required: false })) : form.custom }, "",
      Object.fromEntries(Object.entries(fields).filter(([k]) => k.startsWith("pf_")).map(([k, v]) => [k.slice(3), v])));
    if ("error" in own) return { error: own.error, status: 400 };
    pageValues.push(...own);
  }
  const custom = Object.fromEntries(Object.entries(fields).filter(([k]) => k.startsWith("cf_")).map(([k, v]) => [k.slice(3), v]));
  const extra = checkAgainstPublished(product, input.variant, custom);
  if ("error" in extra) return { error: extra.error, status: 400 };

  let upload: Upload | null = null;
  let direct: { path: string; mime: Mime; size: number; name: string } | null = null;
  const attached = fields.attachment_path ?? "";
  if (attached) {
    if (!isUploadPath(attached, ws.id, "quote-requests")) return { error: "Anexo inválido. Envie de novo.", status: 400 };
    const checked = await inspectUpload(db, attached, PUBLIC_UPLOAD_LIMIT);
    if ("error" in checked) return { error: checked.error, status: 400 };
    direct = { path: attached, ...checked, name: safeName(fields.attachment_name ?? "", checked.mime) };
  } else if (file?.size) {
    const read = await readUpload(file, PUBLIC_UPLOAD_LIMIT);
    if ("error" in read) return { error: read.error, status: 400 };
    upload = read;
  }

  const origin = parseOrigin(fields);
  // Segue para a oportunidade e a atribuição.
  if (input.page) {
    origin.landing_page = input.page;
    if (arm?.versionId) origin.landing_version = arm.versionId;
    if (arm?.experimentId) origin.landing_variant = arm.variant;
  }
  // Só vale o kit que o visitante marcou e que ainda é o da versão publicada: trocado no meio do caminho, não se registra.
  const offered = arm ? [arm.content.kit_id, ...(arm.content.compare_kit_ids ?? [])] : [];
  const kit = fields.kit_interest && offered.includes(fields.kit_interest)
    ? await publicKit(db, ws.id, fields.kit_interest).catch((e) => (console.error("kit da página", e instanceof Error ? e.message : e), null))
    : null;
  if (kit) origin.landing_kit = kit.id;
  const description = [input.description, kit ? kitLine(kit) : "", ...extra, ...pageValues, input.page ? `Página: ${input.page}` : ""].filter(Boolean).join("\n") || null;
  let row: { id: string; protocol: string; public_ref: string } | null = null;
  for (let attempt = 0; !row && attempt < 5; attempt++) {
    const { data, error } = await db.from("quote_requests").insert({
      workspace_id: ws.id, protocol: protocolFor(ws.timezone), idempotency_key: input.idempotency_key,
      product_id: product?.id ?? null, name: input.name, company_name: input.company || null, phone: input.phone,
      quantity: input.quantity ? Number(input.quantity) : null, city: input.city || null,
      needed_by: input.needed_by || null, description, document: input.document || null, origin,
    }).select("id,protocol,public_ref").single();
    if (data) row = data;
    else if (error.code !== "23505") throw new Error(error.message);
    else {
      // Envio repetido em paralelo devolve o mesmo pedido; colisão de protocolo tenta outro.
      const same = await replay();
      if (same) return { protocol: same.protocol, ref: same.public_ref, whatsapp };
    }
  }
  if (!row) throw new Error("Não foi possível gerar o protocolo.");

  // Medição nunca derruba o pedido.
  if (arm) {
    await recordLandingEvent(db, ws.id, arm, "lead", row.id).catch((e) => console.error("lead da página", e instanceof Error ? e.message : e));
  }

  if (direct) {
    const record = {
      workspace_id: ws.id, quote_request_id: row.id, storage_path: direct.path, file_name: direct.name,
      mime_type: direct.mime, size_bytes: direct.size,
    };
    // Sem a linha, a limpeza de arquivos soltos apagaria o anexo do cliente: tenta duas vezes.
    let saved = await db.from("attachments").insert(record);
    if (saved.error) saved = await db.from("attachments").insert(record);
    if (saved.error) console.error("anexo da cotação", row.id, saved.error.message);
  } else if (upload) {
    const path = storagePath(ws.id, "quote-requests", row.id, upload.mime);
    const { error } = await db.storage.from("private-files").upload(path, upload.bytes, { contentType: upload.mime });
    if (error) console.error("anexo da cotação", row.id, error.message);
    else {
      const saved = await db.from("attachments").insert({
        workspace_id: ws.id, quote_request_id: row.id, storage_path: path, file_name: upload.name,
        mime_type: upload.mime, size_bytes: upload.size,
      });
      if (saved.error) console.error("anexo da cotação", row.id, saved.error.message);
    }
  }
  try {
    await linkToCrm(db, ws.id, row.id, input, origin, product?.name ?? null, fields.whatsapp_consent === "on");
  } catch (e) {
    console.error("CRM da cotação", row.id, e instanceof Error ? e.message : e);
  }
  return { protocol: row.protocol, ref: row.public_ref, whatsapp };
}

async function linkToCrm(db: SupabaseClient, workspaceId: string, requestId: string, input: QuoteInput,
  origin: ReturnType<typeof parseOrigin>, productName: string | null, consent: boolean) {
  const document = input.document || null;
  const company = input.company || document
    ? await upsertCompany(db, workspaceId, { name: input.company || input.name, document })
    : null;
  const contact = await upsertContact(db, workspaceId,
    { name: input.name, phone: input.phone, companyId: company?.id ?? null, source: "site" });
  const opportunity = await createOpportunity(db, workspaceId, {
    title: `Cotação: ${productName ?? "brindes para evento"} (${input.company || input.name})`,
    signal: "quote_received", signalReason: "Pedido de cotação enviado pelo site", signalQuality: "high",
    companyId: company?.id ?? null, contactId: contact.id, origin,
    desiredDelivery: input.needed_by || null, dedupeKey: `quote:${requestId}`, inbound: true,
  });
  if (opportunity.blocked) return;
  await db.from("quote_requests").update({ opportunity_id: opportunity.id }).eq("workspace_id", workspaceId).eq("id", requestId);
  await db.from("attachments").update({ opportunity_id: opportunity.id }).eq("workspace_id", workspaceId).eq("quote_request_id", requestId);
  // Falha aqui não perde o pedido: a sincronização diária recupera pela mesma chave.
  await recordTouchpoint(db, workspaceId, {
    opportunityId: opportunity.id, kind: "quote_request", origin, dedupeKey: `quote_request:${requestId}`,
    channel: classify(origin as never) ?? "site",
  }).catch((e) => console.error("touchpoint", e instanceof Error ? e.message : e));
  if (!consent) return;
  // Consentimento do próprio cliente vale para avisos deste pedido, não para ofertas, e não reverte descadastro.
  await db.from("contacts").update({
    whatsapp_permission: "transactional", permission_source: "formulário do site", permission_at: new Date().toISOString(),
  }).eq("workspace_id", workspaceId).eq("id", contact.id).eq("whatsapp_permission", "unknown");
  // A confirmação automática só começa quando o próprio número escreve (ver whatsapp/inbound.ts):
  // o formulário é anônimo e não prova a posse do telefone.
}
