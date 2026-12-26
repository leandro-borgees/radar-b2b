"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { saveScenario, type ScenarioKind } from "@/modules/reports/scenarios";

const MANAGE = ["owner", "commercial_manager"] as const;
const PAGE = "/resultados/simulador";

export async function save(form: FormData) {
  const ctx = await requireContext(MANAGE);
  const values = Object.fromEntries(form.entries());
  try {
    await saveScenario(ctx.supabase, ctx.workspace.id, {
      name: String(form.get("name") ?? ""), kind: String(form.get("kind")) as ScenarioKind, values, fromHistory: form.get("fromHistory") === "1",
    });
  } catch (e) {
    return fail(PAGE, (e as Error).message);
  }
  done(PAGE, "Cenário salvo.");
}

export async function remove(form: FormData) {
  const ctx = await requireContext(MANAGE);
  const { error } = await ctx.supabase.from("simulator_scenarios").delete().eq("workspace_id", ctx.workspace.id).eq("id", String(form.get("id")));
  if (error) fail(PAGE, error.message);
  done(PAGE, "Cenário excluído.");
}
