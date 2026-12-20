"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { nextStatuses, STATUS_LABEL, type Status } from "@/modules/production/flow";
import { must, text } from "@/modules/sales/db";

export async function changeStatus(form: FormData) {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "production", "partner"]);
  const id = text(form, "id");
  const back = `/producao/${id}`;
  const to = text(form, "status") as Status;
  const note = text(form, "note").slice(0, 1000);
  const { data: order } = await supabase.from("production_orders").select("status").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!order) fail("/producao", "Ordem não encontrada.");
  const from = order!.status as Status;
  if (!nextStatuses(from, role === "partner").includes(to)) fail(back, "Mudança de status não permitida.");
  if ((to === "rework" || to === "cancelled") && !note) fail(back, "Informe o motivo.");
  await must(supabase.from("production_orders").update({ status: to }).eq("workspace_id", workspace.id).eq("id", id).eq("status", from).select("id"), back);
  const { error } = await supabase.from("production_events").insert({ workspace_id: workspace.id, order_id: id, status: to, note: note || null });
  if (error) fail(back, error.message);
  done(back, `Status: ${STATUS_LABEL[to]}.`);
}
