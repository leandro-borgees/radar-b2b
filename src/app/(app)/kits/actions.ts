"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { loadCatalog } from "@/modules/kits/catalog";
import { kitViability, TIERS, type KitItem } from "@/modules/kits/rules";
import { must, text } from "@/modules/sales/db";

export async function createKit(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const name = text(form, "name"), occasion = text(form, "occasion"), tier = text(form, "tier");
  if (!name || !occasion || !(tier in TIERS)) fail("/kits", "Informe nome, ocasião e faixa.");
  const items: KitItem[] = [];
  for (let i = 0; i < 6; i++) {
    const product_id = text(form, `product_${i}`);
    if (!product_id) continue;
    const per_kit = Number(text(form, `per_kit_${i}`) || 1);
    if (!Number.isInteger(per_kit) || per_kit < 1) fail("/kits", "Quantidade por kit inválida.");
    if (items.some((x) => x.product_id === product_id)) fail("/kits", "O mesmo produto aparece duas vezes.");
    items.push({ product_id, per_kit });
  }
  if (!items.length) fail("/kits", "Escolha pelo menos um produto.");
  const products = await loadCatalog(supabase, workspace.id);
  // Só entra produto do catálogo desta operação que esteja disponível, com preço e prazo (em alguma quantidade).
  for (const item of items) {
    const product = products.find((p) => p.id === item.product_id);
    const quantity = Math.max(product?.min_quantity ?? 1, product?.commercial?.price_tiers?.[0]?.min_quantity ?? 1);
    const check = kitViability([{ product_id: item.product_id, per_kit: 1 }], products,
      { quantity, today: "2000-01-01", rules: workspace.commercial_rules });
    if (check.problems.length) fail("/kits", check.problems.join(", "));
  }
  await must(supabase.from("kits").insert({ workspace_id: workspace.id, name, occasion, tier, items }).select("id"), "/kits");
  done("/kits", "Kit criado.");
}

export async function toggleKit(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  await must(supabase.from("kits").update({ active: text(form, "active") === "true" })
    .eq("workspace_id", workspace.id).eq("id", text(form, "id")).select("id"), "/kits");
  done("/kits", "Kit atualizado.");
}
