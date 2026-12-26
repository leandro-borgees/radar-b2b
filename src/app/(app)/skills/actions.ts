"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { specFromForm } from "@/modules/skills/form";
import {
  cloneSkill, getVersion, installCatalog, pendingApproval, publishVersion, requestRun, resumeSkill, rollbackSkill,
  saveDraft, submitVersion, suspendSkill, testVersion,
} from "@/modules/skills/service";

const PATH = "/skills";
const MANAGE = ["owner", "commercial_manager"] as const;
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
type Ctx = Awaited<ReturnType<typeof requireContext>>;

/** Papel conferido no servidor; a operação vem da sessão, nunca do formulário. */
async function act(form: FormData, roles: readonly ("owner" | "commercial_manager")[],
  fn: (ctx: Ctx) => Promise<{ msg: string; path?: string }>) {
  const ctx = await requireContext([...roles]);
  const id = text(form, "skill");
  const back = /^[0-9a-f-]{36}$/.test(id) ? `${PATH}/${id}` : PATH;
  let result: { msg: string; path?: string } | null = null, problem = "Falha inesperada.";
  try { result = await fn(ctx); }
  catch (e) { console.error(e); if (e instanceof Error) problem = e.message; }
  if (!result) return fail(back, problem);
  done(result.path ?? back, result.msg);
}

export const install = async (form: FormData) => act(form, MANAGE, async ({ workspace, user }) =>
  ({ msg: `${await installCatalog(adminClient(), workspace.id, user.id)} Skill(s) instalada(s) como rascunho.` }));

export const save = async (form: FormData) => act(form, MANAGE, async ({ workspace, user }) => {
  await saveDraft(adminClient(), workspace.id, text(form, "skill"), specFromForm(form), user.id);
  return { msg: "Rascunho salvo." };
});

export const test = async (form: FormData) => act(form, MANAGE, async ({ workspace }) => {
  const r = await testVersion(adminClient(), workspace.id, text(form, "version"));
  const bad = r.cases.filter((c) => !c.ok).map((c) => `${c.name} (${c.detail})`);
  if (!r.passed) throw new Error(bad.length ? `Teste reprovado: ${bad.join("; ")}` : "Teste reprovado: inclua ao menos um exemplo positivo e um contraexemplo.");
  return { msg: `Teste aprovado: ${r.cases.length} caso(s).` };
});

export const submit = async (form: FormData) => act(form, MANAGE, async ({ workspace }) => {
  await submitVersion(adminClient(), workspace.id, text(form, "version"));
  return { msg: "Enviada para aprovação do proprietário." };
});

export const publish = async (form: FormData) => act(form, ["owner"], async ({ supabase, workspace, user }) => {
  const db = adminClient(), version = text(form, "version");
  await getVersion(db, workspace.id, version);
  const approval = await pendingApproval(db, workspace.id, version);
  // A decisão é registrada com a sessão do proprietário (decide_approval confere o papel no banco).
  if (approval?.status === "pending") {
    const { error } = await supabase.rpc("decide_approval", { p_id: approval.id, p_approve: true, p_hash: approval.content_hash });
    if (error) throw new Error(error.message);
  }
  await publishVersion(db, workspace.id, version, user.id);
  return { msg: "Versão publicada." };
});

export const rollback = async (form: FormData) => act(form, ["owner"], async ({ workspace, user }) => {
  await rollbackSkill(adminClient(), workspace.id, text(form, "version"), user.id);
  return { msg: "Conteúdo anterior publicado como versão nova." };
});

export const suspend = async (form: FormData) => act(form, ["owner"], async ({ workspace }) => {
  await suspendSkill(adminClient(), workspace.id, text(form, "skill"));
  return { msg: "Skill suspensa. Pendências canceladas." };
});

export const resume = async (form: FormData) => act(form, ["owner"], async ({ workspace, user }) => {
  await resumeSkill(adminClient(), workspace.id, text(form, "skill"), user.id);
  return { msg: "Skill retomada." };
});

export const clone = async (form: FormData) => act(form, MANAGE, async ({ workspace, user }) => {
  const c = await cloneSkill(adminClient(), workspace.id, text(form, "skill"), text(form, "slug"), user.id);
  return { msg: "Cópia criada como rascunho.", path: `${PATH}/${c.skillId}` };
});

export const execute = async (form: FormData) => act(form, MANAGE, async ({ workspace, user }) => {
  const db = adminClient(), version = text(form, "version");
  const v = await getVersion(db, workspace.id, version);
  const input: Record<string, unknown> = {};
  for (const f of v.content.inputs) {
    const raw = text(form, `in_${f.name}`);
    if (!raw) { if (f.required) input[f.name] = ""; continue; }
    input[f.name] = f.type === "number" ? Number(raw.replace(",", "."))
      : f.type === "boolean" ? raw === "true" : f.type === "list" ? raw.split("\n").map((x) => x.trim()).filter(Boolean) : raw;
  }
  const { id } = await requestRun(db, workspace.id, version, input, { userId: user.id, dryRun: form.get("mode") !== "real" });
  return { msg: "Execução na fila. Atualize a página para acompanhar.", path: `/agentes/${id}` };
});
