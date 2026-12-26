"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { today } from "@/lib/format";
import { advanceStage } from "@/modules/crm/service";
import { adminClient } from "@/lib/supabase/admin";
import { parseRequest } from "@/modules/kits/configure";
import { convertRecommendation, saveRecommendation, type Choice } from "@/modules/kits/recommendations";
import { loadCatalog } from "@/modules/kits/catalog";
import { KINDS, kitViability, TIERS, type KitItem } from "@/modules/kits/rules";
import { missingTable } from "@/modules/reports/sales";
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

/** O navegador só manda o pedido e os identificadores; o servidor recalcula preço, custo, margem e prazo. */
async function choiceOf(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const query = new URLSearchParams(text(form, "query"));
  const back = `/kits/configurar?${query}`;
  const opportunityId = text(form, "opportunity_id"), billedBy = text(form, "billed_by");
  if (!opportunityId) fail(back, "Escolha a oportunidade.");
  const items: KitItem[] = [];
  for (let i = 0; i < 6; i++) {
    const product_id = text(form, `product_${i}`);
    if (product_id) items.push({ product_id, per_kit: Number(text(form, `per_kit_${i}`)) || 0 });
  }
  if (items.some((i) => !Number.isInteger(i.per_kit) || i.per_kit < 1)) fail(back, "Quantidade por kit inválida.");
  let request;
  try {
    request = parseRequest((k) => query.get(k) ?? "", today(workspace.timezone), workspace.commercial_rules);
  } catch (e) {
    return fail(back, (e as Error).message);
  }
  const choice: Choice = {
    workspaceId: workspace.id, opportunityId, items, request, billedBy: billedBy || workspace.name,
    quoteDays: workspace.commercial_rules.quote_days ?? 2,
  };
  return { supabase, workspace, back, choice };
}

export async function saveKitRecommendation(form: FormData) {
  const { supabase, back, choice } = await choiceOf(form);
  const result = await saveRecommendation(supabase, choice);
  if ("error" in result) fail(back, result.error);
  done(back, "Recomendação salva no CRM.");
}

export async function quoteKit(form: FormData) {
  const { supabase, workspace, back, choice } = await choiceOf(form);
  const result = await convertRecommendation(supabase, choice);
  if ("error" in result) return fail(result.quoteId ? `/cotacoes/${result.quoteId}` : back, result.error);
  if (result.already) done(`/cotacoes/${result.quoteId}`, "Esta recomendação já tinha virado orçamento.");
  try {
    await advanceStage(supabase, adminClient(), workspace.id, choice.opportunityId, "Cotação");
  } catch (e) {
    console.error("avanço do funil Cotação", (e as Error).message);
  }
  const missing = result.evaluated?.unknowns.length ? ` Não prometa ao cliente sem confirmar: ${result.evaluated.unknowns.join("; ")}.` : "";
  done(`/cotacoes/${result.quoteId}`, `Rascunho gerado a partir do kit. Confira insumo, prazo e custos antes de publicar.${missing}`);
}

/** Tipo, estoque e tamanho de um item do catálogo (migração 0043). Vazio = não informado. */
export async function saveSupply(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const id = text(form, "id"), back = `/catalogo/${id}`;
  const kind = text(form, "kind"), raw = text(form, "stock_quantity");
  const stock = raw ? Number(raw) : null;
  if (!Object.hasOwn(KINDS, kind)) fail(back, "Tipo inválido.");
  if (stock !== null && (!Number.isInteger(stock) || stock < 0)) fail(back, "Estoque inválido.");
  const { data: product } = await supabase.from("products").select("id").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!product) fail("/catalogo", "Produto não encontrado.");
  // A data é a da conferência do estoque: mudar só o tamanho não a renova.
  const before = await supabase.from("product_supply").select("stock_quantity,stock_checked_on")
    .eq("workspace_id", workspace.id).eq("product_id", id).maybeSingle();
  const checkedOn = stock === null ? null
    : before.data?.stock_quantity === stock ? before.data.stock_checked_on : today(workspace.timezone);
  const { error } = await supabase.from("product_supply").upsert({
    product_id: id, workspace_id: workspace.id, kind, stock_quantity: stock,
    stock_checked_on: checkedOn,
    size_label: text(form, "size_label").slice(0, 120) || null, updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id,product_id" });
  if (error) fail(back, missingTable(error) ? "Aplique a migração 0043 para registrar estoque e tamanho." : error.message);
  done(back, "Estoque e tamanho salvos.");
}
