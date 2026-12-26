"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { today, toCents } from "@/lib/format";
import { audit } from "@/modules/crm/server";
import { EXCLUSION_REASON, missingTable } from "@/modules/reports/sales";

const MANAGE = ["owner", "commercial_manager"] as const;
const PAGE = "/resultados";
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const explain = (e: { code?: string; message: string }) =>
  missingTable(e) ? "Aplique a migração 0030 para salvar." : e.message;

export async function saveGoal(form: FormData) {
  const ctx = await requireContext(MANAGE);
  const target = toCents(text(form, "target"));
  if (!target) fail(PAGE, "Informe a meta em reais, maior que zero.");
  // Vazio = usar o histórico.
  const money = (k: string) => (text(form, k) ? toCents(text(form, k)) || fail(PAGE, "Ticket médio inválido.") : null);
  const bps = (k: string) => {
    if (!text(form, k)) return null;
    const v = Math.round(Number(text(form, k).replace(",", ".")) * 100);
    return v >= 1 && v <= 10_000 ? v : fail(PAGE, "Taxa inválida: informe acima de 0 até 100%.");
  };
  const month = today(ctx.workspace.timezone).slice(0, 7);
  const row = { workspace_id: ctx.workspace.id, month: `${month}-01`, target_cents: target, ticket_cents: money("ticket"),
    lead_to_proposal_bps: bps("leadToProposal"), proposal_to_order_bps: bps("proposalToOrder") };
  const { error } = await ctx.supabase.from("revenue_goals").upsert(row, { onConflict: "workspace_id,month" });
  if (error) fail(PAGE, explain(error));
  await audit(ctx, "revenue_goal_saved", "revenue_goals", month, row);
  done(PAGE, "Meta do mês salva.");
}

export async function excludeOrder(form: FormData) {
  const ctx = await requireContext(MANAGE);
  const id = text(form, "id"), reason = text(form, "reason");
  if (!Object.hasOwn(EXCLUSION_REASON, reason)) fail(PAGE, "Escolha o motivo.");
  const { error } = await ctx.supabase.from("revenue_exclusions")
    .insert({ workspace_id: ctx.workspace.id, opportunity_id: id, reason });
  if (error) fail(PAGE, explain(error));
  await audit(ctx, "revenue_excluded", "opportunities", id, { reason });
  done(PAGE, "Pedido fora da receita.");
}

export async function includeOrder(form: FormData) {
  const ctx = await requireContext(MANAGE);
  const id = text(form, "id");
  const { error } = await ctx.supabase.from("revenue_exclusions").delete().eq("workspace_id", ctx.workspace.id).eq("opportunity_id", id);
  if (error) fail(PAGE, explain(error));
  await audit(ctx, "revenue_exclusion_removed", "opportunities", id);
  done(PAGE, "Pedido voltou a contar.");
}
