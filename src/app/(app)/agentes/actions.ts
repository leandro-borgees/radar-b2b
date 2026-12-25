"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { HANDLERS } from "@/modules/agents/handlers";
import { agentDef } from "@/modules/agents/registry";
import { cancelTask, createTask, rejectTask, retryTask } from "@/modules/agents/runtime";

const PATH = "/agentes";
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const config = z.object({
  agent: z.string().refine((k) => agentDef(k) !== null),
  autonomy: z.enum(["suggest", "draft", "execute"]),
  model_tier: z.enum(["economy", "standard", "advanced"]),
  schedule_hours: z.union([z.literal("").transform(() => null), int(1, 720)]),
  max_runs_per_day: int(0, 500),
  max_tokens_per_run: int(0, 500000),
  timeout_seconds: int(10, 240),
  max_concurrency: int(1, 5),
});

export async function saveConfig(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const parsed = config.safeParse({ schedule_hours: "", ...Object.fromEntries(form) });
  if (!parsed.success) return fail(PATH, "Confira os valores: há um campo fora do limite.");
  const def = agentDef(parsed.data.agent)!;
  const disabled = form.getAll("disabled_tools").map(String).filter((t) => def.tools.some((d) => d.name === t));
  const before = await supabase.from("agent_configs").select("schedule_hours")
    .eq("workspace_id", workspace.id).eq("agent", def.key).maybeSingle();
  if (before.error) return fail(PATH, "Não foi possível ler a configuração atual.");
  const { error } = await supabase.from("agent_configs").upsert({
    workspace_id: workspace.id, ...parsed.data, enabled: form.get("enabled") === "on", disabled_tools: disabled,
    // Agenda nova vale a partir de agora.
    ...(before.data?.schedule_hours !== parsed.data.schedule_hours ? { next_run_at: null } : {}),
  }, { onConflict: "workspace_id,agent" });
  if (error) return fail(PATH, "Não foi possível salvar a configuração.");
  revalidatePath(PATH);
  done(PATH, `Configuração de ${def.label} salva.`);
}

export async function runNow(form: FormData) {
  // Pedido direto libera as ferramentas de escrita do agente: só a gestão.
  const { supabase, workspace, user } = await requireContext(["owner", "commercial_manager"]);
  const handler = HANDLERS.find((h) => h.standalone && h.agent === form.get("agent") && h.kind === form.get("kind"));
  if (!handler) return fail(PATH, "Este agente não tem essa execução.");
  let id = "";
  try {
    ({ id } = await createTask(adminClient(), workspace.id, {
      agent: handler.agent, kind: handler.kind, title: handler.title, createdBy: user.id,
      dedupeKey: `manual:${handler.kind}:${Math.floor(Date.now() / 60_000)}`,
    }));
  } catch (e) { console.error(e); }
  if (!id) return fail(PATH, "Não foi possível colocar a tarefa na fila.");
  const { data } = await supabase.from("radar_settings").select("automations_paused").eq("workspace_id", workspace.id).maybeSingle();
  revalidatePath(PATH);
  done(`${PATH}/${id}`, data?.automations_paused
    ? "Tarefa na fila, mas os agentes estão interrompidos: ela só roda depois de liberar."
    : "Tarefa na fila. Atualize a página para acompanhar.");
}

const taskAction = z.object({ id: z.uuid(), action: z.enum(["cancel", "reject", "retry", "resolve"]), note: z.string().max(500).default("") });

export async function changeTask(form: FormData) {
  const { workspace, user, role } = await requireContext(COMMERCIAL);
  const input = taskAction.safeParse(Object.fromEntries(form));
  if (!input.success) return fail(PATH, "Pedido inválido.");
  const { id, action, note } = input.data;
  const path = `${PATH}/${id}`;
  if (action === "retry" && role === "sales") return fail(path, "Reprocessar é feito pela gestão.");
  if (action === "reject" && !note.trim()) return fail(path, "Explique por que está reprovando.");
  let ok = false;
  try {
    const db = adminClient();
    if (action === "cancel") ok = await cancelTask(db, workspace.id, id);
    else if (action === "reject") ok = await rejectTask(db, workspace.id, id, note.trim());
    else if (action === "retry") ok = await retryTask(db, workspace.id, id, user.id);
    else {
      const { data, error } = await db.from("agent_tasks").update({ status: "done", reviewed_at: new Date().toISOString() })
        .eq("workspace_id", workspace.id).eq("id", id).eq("status", "waiting_human").select("id");
      if (error) throw new Error(error.message);
      ok = data.length > 0;
    }
  } catch (e) { console.error(e); }
  if (!ok) return fail(path, "Não foi possível: a tarefa mudou de situação. Atualize a página.");
  revalidatePath(path);
  done(path, { cancel: "Tarefa cancelada.", reject: "Resultado reprovado.", retry: "Tarefa devolvida à fila.", resolve: "Revisão concluída." }[action]);
}
