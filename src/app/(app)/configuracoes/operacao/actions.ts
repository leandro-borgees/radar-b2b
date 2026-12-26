"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { brandSchema, rulesSchema } from "@/modules/crm/schemas";
import { audit, parse } from "@/modules/crm/server";

const PATH = "/configuracoes/operacao";

export async function saveOperation(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const brand = parse(brandSchema, form, PATH);
  const { min_margin_percent, fee_percent, ...lead } = parse(rulesSchema, form, PATH);
  // Mescla para não apagar chaves usadas por outros módulos.
  const { data, error } = await ctx.supabase.from("workspaces").update({
    brand: { ...ctx.workspace.brand, ...brand },
    commercial_rules: { ...ctx.workspace.commercial_rules, ...lead, min_margin_bps: Math.round(min_margin_percent * 100), fee_bps: Math.round(fee_percent * 100) },
  }).eq("id", ctx.workspace.id).select("id");
  if (error || !data?.length) fail(PATH, "Não foi possível salvar.");
  await audit(ctx, "update_settings", "workspaces", ctx.workspace.id);
  done(PATH, "Configurações salvas.");
}
