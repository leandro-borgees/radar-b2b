import { cache } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { supabaseUrl } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import type { CustomField, Variant } from "./form";

/** Leituras do site público: cliente admin, sempre filtrando pelo workspace resolvido aqui. */
export type Brand = { name?: string; color?: string; tagline?: string; intro?: string; logo_path?: string; whatsapp?: string; privacy_url?: string };

/** Só https: o valor vem de um campo livre e vira link em página pública. */
export function privacyUrl(value: unknown): string | undefined {
  try {
    const url = new URL(String(value ?? ""));
    return url.protocol === "https:" && !url.username ? url.href : undefined;
  } catch {
    return undefined;
  }
}
export type Product = {
  id: string; slug: string; code: string | null; name: string; description: string | null; material: string | null;
  variants: Variant[]; engraving_types: string[]; custom_fields: CustomField[]; photos: string[]; min_quantity: number; category_id: string | null;
};
export const PRODUCT_COLUMNS = "id,slug,code,name,description,material,variants,engraving_types,custom_fields,photos,min_quantity,category_id";

export const catalogUrl = (path: string) => `${supabaseUrl()}/storage/v1/object/public/catalog/${path}`;

export const getSite = cache(async (slug: string) => {
  if (!/^[a-z0-9-]{2,40}$/.test(slug)) notFound();
  const db = adminClient();
  const { data: ws, error } = await db.from("workspaces").select("id,name,slug,brand,timezone").eq("slug", slug).maybeSingle();
  if (error) throw new Error(error.message);
  if (!ws) notFound();
  const { data: categories } = await db.from("categories").select("id,slug,name").eq("workspace_id", ws.id).order("position").order("name");
  const brand = (ws.brand ?? {}) as Brand;
  // Sob domínio próprio o proxy já acrescenta /s/<slug>; os links ficam na raiz.
  const base = (await headers()).get("x-radar-domain") === "1" ? "" : `/s/${slug}`;
  return { db, ws, brand, categories: categories ?? [], base, name: brand.name || (ws.name as string) };
});

/** `ids` (escolha explícita) vale no lugar da categoria; continua só o que está publicado e disponível. */
export async function publishedProducts(workspaceId: string, categoryId?: string | null, ids: string[] = []) {
  let q = adminClient().from("products").select(PRODUCT_COLUMNS)
    .eq("workspace_id", workspaceId).eq("published", true).eq("available", true).order("name").limit(120);
  if (ids.length) q = q.in("id", ids);
  else if (categoryId) q = q.eq("category_id", categoryId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as Product[];
}

export async function publishedProduct(workspaceId: string, slug: string) {
  const { data, error } = await adminClient().from("products").select(PRODUCT_COLUMNS)
    .eq("workspace_id", workspaceId).eq("slug", slug).eq("published", true).eq("available", true).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Product | null;
}
