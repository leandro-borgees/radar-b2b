"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { toCents, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { reminders, SATISFACTION } from "@/modules/retention/rules";
import { syncRetention } from "@/modules/retention/service";

const PATH = "/carteira";
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function refresh() {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  let message = "", problem = "";
  try {
    const r = await syncRetention(supabase, workspace.id, {
      today: today(workspace.timezone), timezone: workspace.timezone, commercialRules: workspace.commercial_rules,
    });
    message = `${r.created} ações novas. Nada foi enviado.`;
  } catch (e) { problem = e instanceof Error ? e.message : "Falha inesperada."; }
  if (problem) fail(PATH, problem);
  done(PATH, message);
}

export async function setStatus(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const status = text(form, "status");
  if (status !== "done" && status !== "dismissed" && status !== "open") fail(PATH, "Situação inválida.");
  const outcome = text(form, "outcome").slice(0, 500) || null;
  const raw = text(form, "revenue");
  const revenue = raw ? toCents(raw) : null;
  if (raw && revenue === null) fail(PATH, "Receita inválida.");
  let q = supabase.from("retention_actions")
    .update(status === "done" ? { status, outcome, revenue_cents: revenue } : { status })
    .eq("workspace_id", workspace.id).eq("id", text(form, "id"));
  // Bloqueada por descadastro só pode ser descartada.
  if (status !== "dismissed") q = q.neq("status", "blocked");
  const { data, error } = await q.select("id");
  if (error || !data?.length) fail(PATH, "Não foi possível alterar: confira a permissão ou o bloqueio.");
  done(PATH, outcome === SATISFACTION[1] ? "Registrado. Atualize as sugestões para suspender o pedido de avaliação." : "Ação atualizada.");
}

export async function saveReminders(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const retention = reminders({ retention: {
    satisfactionDays: Number(text(form, "satisfaction")), reviewDays: Number(text(form, "review")) } });
  const { data, error } = await supabase.from("workspaces")
    .update({ commercial_rules: { ...(workspace.commercial_rules ?? {}), retention } }).eq("id", workspace.id).select("id");
  if (error || !data?.length) fail(PATH, "Não foi possível salvar os lembretes.");
  done(PATH, `Lembretes: D+${retention.satisfactionDays} e D+${retention.reviewDays} para as próximas sugestões.`);
}
