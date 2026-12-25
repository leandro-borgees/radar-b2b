"use server";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { parseXlsx } from "@/lib/xlsx";
import { loadCatalog } from "@/modules/kits/catalog";
import { optionalBps, optionalCents, optionalInt, parseTiers, planImport, type Change } from "@/modules/kits/enrich";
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
  await supabase.storage.from("catalog").remove([path]);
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

export type ImportState = { rows?: string; changes?: Change[]; errors?: string[]; error?: string };

/** Passo 1: lê o arquivo e mostra o que mudaria. Nada é gravado. */
export async function previewImport(_: ImportState, form: FormData): Promise<ImportState> {
  const { supabase, workspace } = await requireContext(WRITERS);
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Escolha um arquivo CSV ou XLSX." };
  if (file.size > 2 * MB) return { error: "Arquivo acima de 2 MB." };
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const rows = file.name.toLowerCase().endsWith(".xlsx") ? await parseXlsx(bytes) : parseCsv(new TextDecoder().decode(bytes));
    return { rows: JSON.stringify(rows), ...planImport(rows, await loadCatalog(supabase, workspace.id)) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Passo 2: recalcula a partir das linhas revisadas e grava. Não marca os produtos como revisados. */
export async function applyImport(form: FormData) {
  const { supabase, workspace } = await requireContext(WRITERS);
  const back = "/catalogo/pendencias";
  let changes: Change[];
  try {
    const rows = JSON.parse(text(form, "rows")) as unknown;
    if (!Array.isArray(rows) || !rows.every((r) => Array.isArray(r) && r.every((c) => typeof c === "string"))) throw new Error("Prévia inválida.");
    changes = planImport(rows as string[][], await loadCatalog(supabase, workspace.id)).changes;
  } catch (e) {
    return fail(back, (e as Error).message);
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
  done(back, `${saved} produto(s) atualizado(s).`);
}
