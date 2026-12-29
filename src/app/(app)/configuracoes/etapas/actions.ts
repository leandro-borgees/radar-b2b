"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { uuid } from "@/modules/crm/schemas";
import { audit } from "@/modules/crm/server";
import { ensureStages } from "@/modules/crm/service";
import { stageByKey } from "@/modules/crm/stages";
import { stagesProblem } from "@/modules/crm/util";

const PATH = "/configuracoes/etapas";
const KINDS = ["open", "won", "lost", "repurchase"];

export async function stageAction(form: FormData) {
  const ctx = await requireContext(["owner", "commercial_manager"]);
  const { supabase, workspace } = ctx;
  const stages = await ensureStages(supabase, workspace.id);
  const op = String(form.get("op"));
  const id = uuid.safeParse(form.get("id"));
  const stage = id.success ? stages.find((s) => s.id === id.data) : undefined;
  const name = String(form.get("name") ?? "").trim().slice(0, 60);
  const kind = KINDS.find((k) => k === form.get("kind"));
  const table = () => supabase.from("funnel_stages");
  const qualified = stageByKey(stages, "qualified");

  if (op === "add") {
    if (!name || !kind) fail(PATH, "Informe nome e tipo.");
    const position = Math.max(0, ...stages.map((s) => s.position)) + 1;
    const { error } = await table().insert({ workspace_id: workspace.id, name, kind, position });
    if (error) fail(PATH, "Não foi possível criar (nome repetido?).");
  } else {
    if (!stage) return fail(PATH, "Etapa não encontrada.");
    if (op === "save") {
      if (!name || !kind) return fail(PATH, "Informe nome e tipo.");
      // Com a chave estável (0061) o nome é livre; sem ela, a medição depende do nome.
      if (stage.id === qualified?.id && ((!stage.key && name !== stage.name) || kind !== stage.kind)) {
        fail(PATH, `A etapa "${stage.name}" é usada na medição de conversões: ${stage.key ? "o tipo não pode ser alterado" : "não pode ser alterada"}.`);
      }
      const problem = stagesProblem(stages.map((s) => (s.id === stage.id ? { ...s, kind } : s)));
      if (problem) fail(PATH, problem);
      const { error } = await table().update({ name, kind }).eq("workspace_id", workspace.id).eq("id", stage.id);
      if (error) fail(PATH, "Não foi possível salvar (nome repetido?).");
    } else if (op === "up" || op === "down") {
      const next = [...stages];
      const i = next.findIndex((s) => s.id === stage.id), j = op === "up" ? i - 1 : i + 1;
      if (j < 0 || j >= next.length) done(PATH, "Ordem mantida.");
      [next[i], next[j]] = [next[j], next[i]];
      const problem = stagesProblem(next);
      if (problem) fail(PATH, problem);
      for (const [n, s] of next.entries()) {
        const { error } = await table().update({ position: n + 1 }).eq("workspace_id", workspace.id).eq("id", s.id);
        if (error) fail(PATH, "Não foi possível reordenar.");
      }
    } else if (op === "delete") {
      // A FK apaga oportunidades em cascata: só remove etapa vazia.
      if (stage.id === qualified?.id) fail(PATH, `A etapa "${stage.name}" é usada na medição de conversões e não pode ser removida.`);
      const problem = stagesProblem(stages.filter((s) => s.id !== stage.id));
      if (problem) fail(PATH, problem);
      const { count, error: countError } = await supabase.from("opportunities").select("id", { count: "exact", head: true })
        .eq("workspace_id", workspace.id).eq("stage_id", stage.id);
      if (countError || count !== 0) fail(PATH, "Mova as oportunidades antes de remover a etapa.");
      const { error } = await table().delete().eq("workspace_id", workspace.id).eq("id", stage.id);
      if (error) fail(PATH, "Não foi possível remover.");
    } else fail(PATH, "Ação inválida.");
  }
  await audit(ctx, `stage_${op}`, "funnel_stages", stage?.id ?? null, { nome: name || stage?.name });
  done(PATH, "Funil atualizado.");
}
