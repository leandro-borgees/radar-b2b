"use server";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { today } from "@/lib/format";
import { checkFloor } from "@/modules/kits/import-floor";
import { parseXlsx } from "@/lib/xlsx";
import { loadCatalog } from "@/modules/kits/catalog";
import { adminClient } from "@/lib/supabase/admin";
import { sha256 } from "@/lib/crypto";
import { clientFromEnv } from "@/modules/connectors/jobs";
import { downloadSheet } from "@/modules/connectors/service";
import { changesPrices, guessMapping, remapHeader, optionalBps, optionalCents, optionalInt, parseTiers, planImport, type Change } from "@/modules/kits/enrich";
import { parseCsv } from "@/modules/radar/csv";
import { must, text } from "@/modules/sales/db";
import { IMAGE_MIMES, MB, readUpload, storagePath } from "@/modules/sales/files";
import { parseCustomFields, parseVariants, toSlug, type CustomField } from "@/modules/site/form";

const WRITERS = ["owner", "commercial_manager"] as const;

export async function createCategory(form: FormData) {
  const { supabase, workspace } = await requireContext(WRITERS);
  const name = text(form, "name");
  if (!toSlug(name)) fail("/catalogo", "Informe o nome da categoria.");
  await must(supabase.from("categories").insert({ workspace_id: workspace.id, name, slug: toSlug(name) }).select("id"), "/catalogo");
  done("/catalogo", "Categoria criada.");
}

export async function createProduct(form: FormData) {
  const { supabase, workspace } = await requireContext(WRITERS);
  const name = text(form, "name");
  if (!toSlug(name)) fail("/catalogo", "Informe o nome do produto.");
  const [row] = await must(supabase.from("products").insert({ workspace_id: workspace.id, name, slug: toSlug(name) }).select("id"), "/catalogo");
  redirect(`/catalogo/${row.id}`);
}

export async function saveProduct(form: FormData) {
  const { supabase, workspace } = await requireContext(WRITERS);
  const id = text(form, "id");
  const back = `/catalogo/${id}`;
  const min = Number(text(form, "min_quantity") || 1);
  if (!Number.isInteger(min) || min < 1) fail(back, "Quantidade mínima inválida.");
  let fields: CustomField[] = [];
  try {
    fields = parseCustomFields(text(form, "custom_fields"));
  } catch (e) {
    fail(back, (e as Error).message);
  }
  await must(supabase.from("products").update({
    name: text(form, "name"), code: text(form, "code") || null, material: text(form, "material") || null,
    description: text(form, "description") || null, category_id: text(form, "category_id") || null,
    variants: parseVariants(text(form, "variants")), custom_fields: fields, min_quantity: min,
    engraving_types: text(form, "engraving_types").split(",").map((s) => s.trim()).filter(Boolean),
    published: form.get("published") === "on", available: form.get("available") === "on",
  }).eq("workspace_id", workspace.id).eq("id", id).select("id"), back);
  done(back, "Produto salvo.");
}

export async function addPhoto(form: FormData) {
  const { supabase, workspace } = await requireContext(WRITERS);
  const id = text(form, "id");
  const back = `/catalogo/${id}`;
  const file = form.get("photo");
  if (!(file instanceof File)) fail(back, "Escolha uma foto.");
  const upload = await readUpload(file as File, 4 * MB, IMAGE_MIMES);
  if ("error" in upload) return fail(back, upload.error);
  const { data: product } = await supabase.from("products").select("photos").eq("workspace_id", workspace.id).eq("id", id).single();
  if (!product) fail("/catalogo", "Produto não encontrado.");
  const path = storagePath(workspace.id, "products", id, upload.mime);
  const { error } = await supabase.storage.from("catalog").upload(path, upload.bytes, { contentType: upload.mime });
  if (error) fail(back, error.message);
  await must(supabase.from("products").update({ photos: [...product!.photos, path] }).eq("workspace_id", workspace.id).eq("id", id).select("id"), back);
  done(back, "Foto adicionada.");
}

export async function removePhoto(form: FormData) {
  const { supabase, workspace } = await requireContext(WRITERS);
  const id = text(form, "id");
  const back = `/catalogo/${id}`;
  const path = text(form, "path");
  const { data: product } = await supabase.from("products").select("photos").eq("workspace_id", workspace.id).eq("id", id).single();
  if (!product?.photos.includes(path)) fail(back, "Foto não encontrada.");
  await must(supabase.from("products").update({ photos: product!.photos.filter((p: string) => p !== path) })
    .eq("workspace_id", workspace.id).eq("id", id).select("id"), back);
  // Foto congelada numa proposta publicada continua guardada (sem a migração 0053 a consulta falha e apaga como antes).
  const { data: frozen } = await supabase.from("quote_versions").select("id").eq("workspace_id", workspace.id)
    .contains("public_assets", { items: [{ photo: path }] }).limit(1);
  if (!frozen?.length) await supabase.storage.from("catalog").remove([path]);
  done(back, "Foto removida.");
}

export async function saveCommercials(form: FormData) {
  const { supabase, workspace } = await requireContext(WRITERS);
  const id = text(form, "id");
  const back = `/catalogo/${id}`;
  let row: Record<string, unknown>;
  try {
    row = {
      cost_cents: optionalCents(text(form, "cost"), "custo"), price_tiers: parseTiers(text(form, "price_tiers")),
      technique: text(form, "technique") || null, freight_note: text(form, "freight_note") || null,
      conditions: text(form, "conditions") || null, min_margin_bps: optionalBps(text(form, "min_margin"), "margem mínima"),
      supplier_lead_days: optionalInt(text(form, "supplier_lead_days"), "prazo do fornecedor"),
      art_days: optionalInt(text(form, "art_days"), "dias de arte"),
      personalization_days: optionalInt(text(form, "personalization_days"), "dias de personalização"),
    };
  } catch (e) {
    return fail(back, (e as Error).message);
  }
  const { data: product } = await supabase.from("products").select("id").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!product) fail("/catalogo", "Produto não encontrado.");
  // Só a confirmação explícita marca o mínimo como revisado; sem ela o valor anterior fica.
  if (form.get("min_confirmed") === "on") row.reviewed_at = new Date().toISOString();
  await must(supabase.from("product_commercials")
    .upsert({ workspace_id: workspace.id, product_id: id, ...row }, { onConflict: "workspace_id,product_id" })
    .select("id"), back);
  done(back, "Dados comerciais salvos.");
}

export type ImportState = {
  rows?: string; changes?: Change[]; errors?: string[]; error?: string;
  head?: string[]; mapping?: string[]; source?: string; fileName?: string; prices?: boolean;
  /** Só o proprietário autoriza preço abaixo do piso. */
  owner?: boolean;
};

async function parseSheet(name: string, bytes: Uint8Array) {
  return name.toLowerCase().endsWith(".xlsx") ? await parseXlsx(bytes) : parseCsv(new TextDecoder().decode(bytes));
}

/** Passo 1: lê o arquivo (ou a planilha do Drive), aplica o mapeamento e mostra o que mudaria. Nada é gravado. */
export async function previewImport(_: ImportState, form: FormData): Promise<ImportState> {
  const { supabase, workspace, role } = await requireContext(WRITERS);
  let state: ImportState = {};
  try {
    let rows: string[][], fileName = text(form, "file_name");
    const source = text(form, "source");
    if (source) rows = JSON.parse(source) as string[][];
    else if (text(form, "drive_item")) {
      const sheet = await downloadSheet(adminClient(), workspace.id, text(form, "drive_item"), { fetch, client: clientFromEnv() });
      fileName = sheet.name;
      rows = await parseSheet(sheet.name, sheet.bytes);
    } else {
      const file = form.get("file");
      if (!(file instanceof File) || !file.size) return { error: "Escolha um arquivo CSV ou XLSX." };
      if (file.size > 2 * MB) return { error: "Arquivo acima de 2 MB." };
      fileName = file.name;
      rows = await parseSheet(file.name, new Uint8Array(await file.arrayBuffer()));
    }
    if (!rows.length) return { error: "Arquivo vazio." };
    const head = rows[0];
    const mapping = source ? head.map((_, i) => text(form, `map_${i}`)) : guessMapping(head);
    state = { source: JSON.stringify(rows), head, mapping, fileName };
    const mapped = remapHeader(rows, mapping);
    const products = await loadCatalog(supabase, workspace.id);
    const plan = planImport(mapped, products);
    const changes = checkFloor(plan.changes, products, workspace.commercial_rules, today(workspace.timezone));
    return { ...state, rows: JSON.stringify(mapped), prices: changesPrices(changes), owner: role === "owner", errors: plan.errors, changes };
  } catch (e) {
    return { ...state, error: (e as Error).message };
  }
}

/** Passo 2: recalcula a partir das linhas revisadas e grava. Não marca os produtos como revisados. */
export async function applyImport(form: FormData) {
  const { supabase, workspace, user, role } = await requireContext(WRITERS);
  const back = "/catalogo/pendencias";
  let changes: Change[];
  try {
    const rows = JSON.parse(text(form, "rows")) as unknown;
    if (!Array.isArray(rows) || !rows.every((r) => Array.isArray(r) && r.every((c) => typeof c === "string"))) throw new Error("Prévia inválida.");
    const products = await loadCatalog(supabase, workspace.id);
    changes = checkFloor(planImport(rows as string[][], products).changes, products, workspace.commercial_rules, today(workspace.timezone));
  } catch (e) {
    return fail(back, (e as Error).message);
  }
  if (changesPrices(changes) && !form.get("policy_ok")) fail(back, "Marque que conferiu preços e custos com a política comercial.");
  // Conferido de novo no servidor, com as regras de agora.
  const below = changes.filter((c) => c.floor?.below.length);
  if (below.length) {
    const codes = below.map((c) => c.code).join(", ");
    if (role !== "owner") fail(back, `Abaixo do piso de margem: ${codes}. Somente o proprietário autoriza; corrija ou retire essas linhas.`);
    if (!form.get("floor_ok")) fail(back, `Abaixo do piso de margem: ${codes}. Marque a autorização para gravar.`);
  }
  let saved = 0;
  for (const c of changes) {
    const failed = (message: string) => fail(back, `${saved} produto(s) gravado(s). Falhou em ${c.code}: ${message}`);
    if (Object.keys(c.product).length) {
      const { data, error } = await supabase.from("products").update(c.product).eq("workspace_id", workspace.id).eq("id", c.productId).select("id");
      if (error || !data?.length) failed(error?.message ?? "sem permissão");
    }
    if (Object.keys(c.commercial).length) {
      const { error } = await supabase.from("product_commercials")
        .upsert({ workspace_id: workspace.id, product_id: c.productId, ...c.commercial }, { onConflict: "workspace_id,product_id" });
      if (error) failed(error.message);
    }
    saved++;
  }
  // Histórico da importação (antes → depois), na mesma tabela das demais importações.
  const history = await supabase.from("import_batches").upsert({
    workspace_id: workspace.id, kind: "catalog", file_name: text(form, "file_name").slice(0, 200) || "planilha",
    file_hash: sha256(text(form, "rows")), status: "done", total_rows: saved, ok_rows: saved,
    mapping: { changes: changes.map((c) => ({ productId: c.productId, code: c.code, diff: c.diff, ...(c.floor?.below.length ? { belowFloor: c.floor.below } : {}) })), by: user.id },
  }, { onConflict: "workspace_id,kind,file_hash", ignoreDuplicates: true });
  if (history.error) console.error("import_batches", history.error.message);
  done(back, `${saved} produto(s) atualizado(s).`);
}
