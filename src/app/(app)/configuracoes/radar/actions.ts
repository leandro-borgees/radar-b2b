"use server";
import { revalidatePath } from "next/cache";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { toCents } from "@/lib/format";
import { parseList, parseWeights, percentToBps, WEIGHT_KEYS } from "@/modules/assistant/rules";

const PATH = "/configuracoes/radar";

export async function saveRadar(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const text = (name: string) => String(form.get(name) ?? "").trim();

  const weights = parseWeights(Object.fromEntries(WEIGHT_KEYS.map((k) => [k, form.get(`w_${k}`)])));
  if ("error" in weights) return fail(PATH, weights.error);
  const ticket = text("ticket") ? toCents(text("ticket")) : null;
  if (text("ticket") && ticket === null) return fail(PATH, "Ticket desejado inválido.");
  const budget = text("budget") ? toCents(text("budget")) : 0;
  if (budget === null) return fail(PATH, "Verba de mídia inválida.");
  const margin = percentToBps(text("margin"));
  if (margin === undefined) return fail(PATH, "Margem desejada: informe um percentual de 0 a 100.");
  const limit = text("ai_limit");
  if (limit && !(/^\d{1,9}$/.test(limit))) return fail(PATH, "Limite de tokens: informe um número inteiro.");
  const capacity = Number(text("capacity"));
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1000) return fail(PATH, "Capacidade diária: de 1 a 1000.");

  const icp = text("icp").slice(0, 2000) || null;
  const current = await supabase.from("radar_settings").select("icp").eq("workspace_id", workspace.id).maybeSingle();
  if (current.error) return fail(PATH, "Não foi possível ler as configurações.");
  const confirm = form.get("intent") === "confirm";
  if (confirm && !icp) return fail(PATH, "Escreva o perfil ideal antes de confirmar.");

  const { error } = await supabase.from("radar_settings").upsert({
    workspace_id: workspace.id, goals: text("goals").slice(0, 2000) || null, icp,
    // Perfil alterado perde a confirmação.
    ...(confirm ? { icp_confirmed_at: new Date().toISOString() }
      : (current.data?.icp ?? null) !== icp ? { icp_confirmed_at: null } : {}),
    segments: parseList(text("segments")), regions: parseList(text("regions")), priority_zones: parseList(text("zones")),
    target_ticket_cents: ticket, target_margin_bps: margin, monthly_media_budget_cents: budget,
    ai_monthly_token_limit: limit ? Number(limit) : null, daily_capacity: capacity, score_weights: weights.weights,
    updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (error) return fail(PATH, "Não foi possível salvar.");
  revalidatePath(PATH);
  done(PATH, confirm ? "Configurações salvas e perfil ideal confirmado." : "Configurações salvas.");
}
