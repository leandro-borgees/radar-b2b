"use server";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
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
  const upload = await readUpload(file as File, 5 * MB, IMAGE_MIMES);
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
