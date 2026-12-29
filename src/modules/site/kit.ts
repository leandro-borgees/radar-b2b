/** Kit na página pública: só ativo, com todos os itens publicados, disponíveis e compatíveis. Nunca lê custo. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { kitItems } from "@/modules/kits/rules";
import { missingTable } from "@/modules/reports/sales";

export type PublicKit = { id: string; name: string; occasion: string; items: { name: string; slug: string; photo: string | null; per_kit: number }[] };

/** `db` pode ser o cliente administrativo: toda leitura filtra pela operação. */
export async function publicKit(db: SupabaseClient, ws: string, kitId: string | null | undefined): Promise<PublicKit | null> {
  if (!kitId) return null;
  const kit = await db.from("kits").select("id,name,occasion,items").eq("workspace_id", ws).eq("id", kitId).eq("active", true).maybeSingle();
  if (kit.error) throw new Error(kit.error.message);
  if (!kit.data) return null;
  const items = kitItems(kit.data.items);
  if (!items.length) return null;
  const ids = items.map((i) => i.product_id);
  const products = await db.from("products").select("id,name,slug,photos").eq("workspace_id", ws)
    .eq("published", true).eq("available", true).in("id", ids);
  if (products.error) throw new Error(products.error.message);
  const byId = new Map((products.data as { id: string; name: string; slug: string; photos: string[] | null }[]).map((p) => [p.id, p]));
  if (!ids.every((id) => byId.has(id))) return null;
  // Regra criada depois do kit também tira o kit do ar. Sem a 0059 não há regras.
  const rules = await db.from("kit_compatibility").select("product_a,product_b").eq("workspace_id", ws).in("product_a", ids).in("product_b", ids).limit(1);
  if (rules.error && !missingTable(rules.error)) throw new Error(rules.error.message);
  if (rules.data?.length) return null;
  return {
    id: kit.data.id, name: kit.data.name, occasion: kit.data.occasion,
    items: items.map((i) => { const p = byId.get(i.product_id)!; return { name: p.name, slug: p.slug, photo: p.photos?.[0] ?? null, per_kit: i.per_kit }; }),
  };
}

/** Kit principal e os de comparação que podem ir ao ar, sem repetir. */
export async function publicKits(db: SupabaseClient, ws: string, c: { kit_id: string; compare_kit_ids?: string[] }) {
  const ids = [...new Set([c.kit_id, ...(c.compare_kit_ids ?? [])])].filter(Boolean);
  return (await Promise.all(ids.map((id) => publicKit(db, ws, id)))).filter((k): k is PublicKit => !!k);
}

/** Linha do pedido: o que o visitante marcou, com a composição do dia. */
export const kitLine = (k: PublicKit) => `Kit escolhido: ${k.name} (${k.items.map((i) => `${i.per_kit} x ${i.name}`).join(", ")})`;
