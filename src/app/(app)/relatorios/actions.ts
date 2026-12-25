"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { saveReport } from "@/modules/learning/report";

export async function generateReport(form: FormData) {
  const { workspace } = await requireContext(["owner", "commercial_manager"]);
  const kind = form.get("kind") === "monthly" ? "monthly" : "weekly";
  let problem = "";
  try { await saveReport(adminClient(), workspace.id, kind, today(workspace.timezone), workspace.timezone); }
  catch (e) { problem = e instanceof Error ? e.message : "Falha inesperada."; }
  if (problem) fail("/relatorios", problem);
  done("/relatorios", "Relatório do último período completo gravado.");
}
