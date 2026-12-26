"use server";
import { randomUUID } from "node:crypto";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { retryTask } from "@/modules/agents/runtime";
import { APPROVAL_KIND } from "@/modules/processes/agent";
import { processFromForm } from "@/modules/processes/form";
import {
  cancelRun, confirmStep, createProcess, getProcess, installProcesses, completeProcesses, publishVersion, resumeDecided, saveBaseline, saveDraft, setState, startProcess,
} from "@/modules/processes/service";

const PATH = "/processos";
const MANAGE = ["owner", "commercial_manager"] as const;
const OWNER = ["owner"] as const;
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
type Ctx = Awaited<ReturnType<typeof requireContext>>;

/** Papel conferido no servidor; a operação vem da sessão, nunca do formulário. */
async function act(form: FormData, roles: readonly ("owner" | "commercial_manager" | "sales")[], fn: (ctx: Ctx, process: string) => Promise<string>) {
  const ctx = await requireContext([...roles]);
  const id = text(form, "process");
  const back = /^[0-9a-f-]{36}$/.test(id) ? `${PATH}/${id}` : PATH;
  let message: string | null = null, problem = "Falha inesperada.";
  try { message = await fn(ctx, id); }
  catch (e) { console.error(e); if (e instanceof Error) problem = e.message; }
  if (message === null) return fail(back, problem);
  done(back, message);
}

/** A etapa informada precisa ser de um processo desta operação. */
async function stepOf(ws: string, taskId: string) {
  const { data } = await adminClient().from("agent_tasks").select("id,kind,input").eq("workspace_id", ws).eq("id", taskId).maybeSingle();
  if (!data?.input?.runId) throw new Error("Etapa não encontrada.");
  return data as { id: string; kind: string };
}

export const install = async (form: FormData) => act(form, MANAGE, async ({ workspace, user }) => {
  const added = await installProcesses(adminClient(), workspace.id, user.id);
  const completed = await completeProcesses(adminClient(), workspace.id, user.id);
  return `${added} processo(s) instalado(s) como rascunho, desligados; ${completed} com descrição completada em rascunho.`;
});

/** Cadastro: nasce como rascunho desligado, com uma tarefa de pessoa, e é detalhado no editor. */
export const create = async (form: FormData) => {
  const ctx = await requireContext([...MANAGE]);
  let id: string | null = null, problem = "Falha inesperada.";
  try {
    const name = text(form, "name");
    const slug = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    id = (await createProcess(adminClient(), ctx.workspace.id, slug, {
      name, objective: text(form, "objective"), risk: "medium", autonomy: "suggest", trigger: { type: "manual" },
      delegation: { recurring: false, documented: false, computer: true, detectable: false, commitment: false },
      steps: [{ key: "tarefa", title: "Primeira etapa", type: "human" }],
    }, ctx.user.id)).processId;
  } catch (e) {
    console.error(e);
    problem = "Não foi possível cadastrar: informe nome e objetivo, com um nome ainda não usado.";
  }
  if (!id) return fail(PATH, problem);
  done(`${PATH}/${id}`, "Processo cadastrado como rascunho.");
};

export const save = async (form: FormData) => act(form, MANAGE, async ({ workspace, user }, id) => {
  const db = adminClient();
  const { latest } = await getProcess(db, workspace.id, id);
  await saveDraft(db, workspace.id, id, processFromForm(form, latest.content), user.id);
  return "Rascunho salvo.";
});

export const publish = async (form: FormData) => act(form, OWNER, async ({ workspace, user }) => {
  await publishVersion(adminClient(), workspace.id, text(form, "version"), user.id);
  return "Versão publicada. Aprovações da versão anterior foram revogadas.";
});

export const state = async (form: FormData) => {
  const next = text(form, "state");
  // Ligar é do proprietário; pausar e desligar, quem gerencia também pode.
  return act(form, next === "active" ? OWNER : MANAGE, async ({ workspace }, id) => {
    if (next !== "active" && next !== "paused" && next !== "off") throw new Error("Situação inválida.");
    await setState(adminClient(), workspace.id, id, next);
    return { active: "Processo ligado.", paused: "Processo pausado.", off: "Processo desligado. Execuções abertas canceladas." }[next];
  });
};

export const start = async (form: FormData) => act(form, MANAGE, async ({ workspace, user }, id) => {
  const dryRun = text(form, "dry") === "1";
  await startProcess(adminClient(), workspace.id, id, { trigger: "manual", slot: `manual:${text(form, "nonce") || randomUUID()}`, userId: user.id, dryRun });
  return dryRun ? "Teste na fila: nada será enviado nem alterado." : "Execução na fila.";
});

export const decide = async (form: FormData) => act(form, OWNER, async ({ supabase, workspace }) => {
  const task = await stepOf(workspace.id, text(form, "task"));
  const db = adminClient(), approve = text(form, "approve") === "1";
  const { data, error } = await db.from("approvals").select("id,content_hash").eq("workspace_id", workspace.id)
    .eq("action_kind", APPROVAL_KIND).eq("subject", task.id).eq("status", "pending").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || data.content_hash !== text(form, "hash")) throw new Error("O pedido mudou ou não está mais pendente. Atualize a página.");
  // A decisão é gravada com a sessão do proprietário (decide_approval confere o papel no banco).
  const r = await supabase.rpc("decide_approval", { p_id: data.id, p_approve: approve, p_hash: data.content_hash });
  if (r.error || r.data !== true) throw new Error(r.error?.message ?? "Não foi possível registrar a decisão.");
  await resumeDecided(db, workspace.id);
  return approve ? "Etapa aprovada." : "Etapa reprovada.";
});

export const confirm = async (form: FormData) => act(form, ["owner", "commercial_manager", "sales"], async ({ workspace, user }) => {
  await confirmStep(adminClient(), workspace.id, text(form, "task"), user.id);
  return "Tarefa marcada como concluída.";
});

export const retry = async (form: FormData) => act(form, MANAGE, async ({ workspace, user }) => {
  const task = await stepOf(workspace.id, text(form, "task"));
  // Etapas de controle retomam sozinhas; aqui só o que falhou.
  if (!await retryTask(adminClient(), workspace.id, task.id, user.id)) throw new Error("A etapa não pode ser reprocessada agora.");
  return "Etapa de volta à fila.";
});

export const cancel = async (form: FormData) => act(form, MANAGE, async ({ workspace }) => {
  await cancelRun(adminClient(), workspace.id, text(form, "run"));
  return "Execução cancelada.";
});

export const baseline = async (form: FormData) => act(form, MANAGE, async ({ workspace, user }, id) => {
  const hourly = text(form, "hourly").replace(",", ".");
  await saveBaseline(adminClient(), workspace.id, id, {
    manualMinutes: Number(text(form, "manual").replace(",", ".")), interventionMinutes: Number(text(form, "intervention").replace(",", ".")),
    hourlyCostCents: hourly ? Math.round(Number(hourly) * 100) : null, source: text(form, "source"), userId: user.id,
    kind: text(form, "kind") === "measured" ? "measured" : "estimated",
  });
  return "Referência salva.";
});
