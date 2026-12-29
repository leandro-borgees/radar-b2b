"use server";

import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { audit } from "@/modules/crm/server";
import { parsePolicy } from "@/modules/sales/margin-policy";

const PATH = "/configuracoes/margem";

export async function createPolicy(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  const v = parsePolicy((n) => String(form.get(n) ?? ""));
  if ("error" in v) return fail(PATH, v.error!);
  const { data, error } = await supabase.from("margin_policies").insert({ workspace_id: workspace.id, ...v }).select("id").single();
  if (error) fail(PATH, "Não foi possível salvar. Confira se as migrações 0056 e 0063 (produto e vigência) estão aplicadas.");
  await audit({ workspace, user }, "margin_policy_created", "margin_policies", data!.id, v);
  done(PATH, "Regra criada.");
}

export async function togglePolicy(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner"]);
  const id = String(form.get("id") ?? ""), active = form.get("active") === "true";
  const { data, error } = await supabase.from("margin_policies").update({ active }).eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(PATH, "Regra não encontrada.");
  await audit({ workspace, user }, "margin_policy_changed", "margin_policies", id, { active });
  done(PATH, active ? "Regra reativada." : "Regra desativada.");
}
