/**
 * Ciclo de vida das Skills. `db` é o cliente service_role: quem chama confere o papel e informa a operação
 * resolvida no servidor. Toda consulta filtra por workspace_id.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { consumeApproval, requestApproval, stable } from "@/modules/agents/approvals";
import { cancelTask, createTask } from "@/modules/agents/runtime";
import { CATALOG } from "./catalog";
import { findCycle, inputSchema, parseSpec, testSpec, type Spec, type Status } from "./contract";

export type SkillRow = { id: string; slug: string; suspended_at: string | null; cloned_from: string | null };
export type VersionRow = {
  id: string; skill_id: string; number: number; status: Status; content: Spec; content_hash: string;
  test_result: { passed: boolean; cases: { name: string; kind: string; ok: boolean; detail: string }[] } | null;
  restored_from: number | null; created_at: string; published_at: string | null; author_id: string | null;
};
export const VERSION_COLS = "id,skill_id,number,status,content,content_hash,test_result,restored_from,created_at,published_at,author_id";

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const hashOf = (spec: Spec) => sha256(stable(spec));

export async function getSkill(db: SupabaseClient, ws: string, skillId: string) {
  const skill = must(await db.from("skills").select("id,slug,suspended_at,cloned_from").eq("workspace_id", ws).eq("id", skillId).maybeSingle()) as SkillRow | null;
  if (!skill) throw new Error("Skill não encontrada.");
  const versions = must(await db.from("skill_versions").select(VERSION_COLS).eq("workspace_id", ws).eq("skill_id", skillId)
    .order("number", { ascending: false })) as unknown as VersionRow[];
  return { skill, versions };
}

export async function getVersion(db: SupabaseClient, ws: string, versionId: string) {
  const row = must(await db.from("skill_versions").select(VERSION_COLS).eq("workspace_id", ws).eq("id", versionId).maybeSingle()) as unknown as VersionRow | null;
  if (!row) throw new Error("Versão não encontrada.");
  return row;
}

export async function listSkills(db: SupabaseClient, ws: string) {
  const [skills, versions] = await Promise.all([
    db.from("skills").select("id,slug,suspended_at,cloned_from").eq("workspace_id", ws).order("slug").limit(500).then(must),
    db.from("skill_versions").select(VERSION_COLS).eq("workspace_id", ws).order("number", { ascending: false }).limit(1000).then(must),
  ]);
  return (skills as SkillRow[]).flatMap((s) => {
    const mine = (versions as unknown as VersionRow[]).filter((v) => v.skill_id === s.id);
    const live = mine.find((v) => v.status === "published" || v.status === "suspended");
    return mine[0] ? [{ ...s, latest: mine[0], live: live ?? null }] : [];
  });
}

/** Grafo slug -> dependências, com a especificação nova no lugar da atual. Vale a vigente; sem ela, a mais nova. */
async function checkDependencies(db: SupabaseClient, ws: string, slug: string, spec: Spec) {
  const all = await listSkills(db, ws);
  const graph = new Map(all.map((s) => [s.slug, (s.live ?? s.latest).content.dependencies]));
  graph.set(slug, spec.dependencies);
  const missing = spec.dependencies.find((d) => !graph.has(d));
  if (missing) throw new Error(`Dependência inexistente: ${missing}.`);
  const cycle = findCycle(graph);
  if (cycle) throw new Error(`Dependência circular: ${cycle.join(" -> ")}.`);
}

async function insertVersion(db: SupabaseClient, ws: string, skillId: string, number: number, spec: Spec, userId: string | null,
  extra: Record<string, unknown> = {}) {
  return (must(await db.from("skill_versions").insert({
    workspace_id: ws, skill_id: skillId, number, content: spec, content_hash: hashOf(spec), author_id: userId, ...extra,
  }).select("id").single()) as { id: string }).id;
}

async function insertSkill(db: SupabaseClient, ws: string, slug: string, spec: Spec, userId: string | null, clonedFrom: string | null = null) {
  const skillId = (must(await db.from("skills").insert({ workspace_id: ws, slug, cloned_from: clonedFrom }).select("id").single()) as { id: string }).id;
  const versionId = await insertVersion(db, ws, skillId, 1, spec, userId);
  return { skillId, versionId };
}

export async function createSkill(db: SupabaseClient, ws: string, slug: string, value: unknown, userId: string) {
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) throw new Error("Identificador inválido: use letras minúsculas, números e hífen.");
  const spec = parseSpec(value);
  await checkDependencies(db, ws, slug, spec);
  return insertSkill(db, ws, slug, spec, userId);
}

/** Instala o que ainda falta do catálogo, sempre como rascunho. Repetir não duplica nem sobrescreve. */
export async function installCatalog(db: SupabaseClient, ws: string, userId: string) {
  const have = new Set((must(await db.from("skills").select("slug").eq("workspace_id", ws)) as { slug: string }[]).map((s) => s.slug));
  const missing = CATALOG.filter((c) => !have.has(c.slug));
  for (const c of missing) await insertSkill(db, ws, c.slug, parseSpec(c.spec), userId);
  return missing.length;
}

/** Edita o rascunho aberto; se a versão mais nova já saiu do rascunho, cria a próxima. */
export async function saveDraft(db: SupabaseClient, ws: string, skillId: string, value: unknown, userId: string) {
  const { skill, versions } = await getSkill(db, ws, skillId);
  const spec = parseSpec(value);
  await checkDependencies(db, ws, skill.slug, spec);
  const latest = versions[0];
  if (latest.status !== "draft" && latest.status !== "testing") return insertVersion(db, ws, skillId, latest.number + 1, spec, userId);
  const saved = must(await db.from("skill_versions").update({ content: spec, content_hash: hashOf(spec), status: "draft", test_result: null, author_id: userId })
    .eq("workspace_id", ws).eq("id", latest.id).in("status", ["draft", "testing"]).select("id")) as unknown[];
  if (!saved.length) throw new Error("A versão mudou de situação. Atualize a página.");
  return latest.id;
}

export async function cloneSkill(db: SupabaseClient, ws: string, skillId: string, slug: string, userId: string) {
  const { versions } = await getSkill(db, ws, skillId);
  const source = versions.find((v) => v.status === "published") ?? versions[0];
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) throw new Error("Identificador inválido: use letras minúsculas, números e hífen.");
  return insertSkill(db, ws, slug, { ...source.content, name: `${source.content.name} (adaptada)`.slice(0, 300) }, userId, skillId);
}

/** Roda os exemplos da própria versão. Sem IA e sem efeito. */
export async function testVersion(db: SupabaseClient, ws: string, versionId: string) {
  const v = await getVersion(db, ws, versionId);
  if (v.status !== "draft" && v.status !== "testing") throw new Error("Só um rascunho pode ser testado.");
  const result = testSpec(parseSpec(v.content));
  must(await db.from("skill_versions").update({ status: "testing", test_result: result })
    .eq("workspace_id", ws).eq("id", versionId).eq("content_hash", v.content_hash).in("status", ["draft", "testing"]));
  return result;
}

const approvalOf = (v: VersionRow) => ({
  actionKind: "skill.publish", subject: v.id, content: { versionId: v.id, contentHash: v.content_hash },
});

export async function submitVersion(db: SupabaseClient, ws: string, versionId: string) {
  const v = await getVersion(db, ws, versionId);
  // Reenviar renova um pedido vencido, recusado ou revogado.
  if ((v.status !== "testing" && v.status !== "awaiting_approval") || !v.test_result?.passed) throw new Error("Envie para aprovação só uma versão com teste aprovado.");
  const approvalId = await requestApproval(db, ws, { ...approvalOf(v), title: `Publicar a Skill ${v.content.name} v${v.number}`, ttlHours: 168 });
  must(await db.from("skill_versions").update({ status: "awaiting_approval" }).eq("workspace_id", ws).eq("id", versionId).in("status", ["testing", "awaiting_approval"]));
  return approvalId;
}

export const pendingApproval = async (db: SupabaseClient, ws: string, versionId: string) =>
  must(await db.from("approvals").select("id,content_hash,status").eq("workspace_id", ws).eq("action_kind", "skill.publish")
    .eq("subject", versionId).in("status", ["pending", "approved"]).maybeSingle()) as { id: string; content_hash: string; status: string } | null;

async function publishNow(db: SupabaseClient, ws: string, versionId: string, userId: string) {
  const ok = must(await db.rpc("publish_skill_version", { p_ws: ws, p_version: versionId, p_user: userId }));
  if (ok !== true) throw new Error("Não foi possível publicar: a versão mudou de situação.");
}

/** A aprovação precisa ter sido dada antes (decide_approval, só o proprietário) e vale uma vez. */
export async function publishVersion(db: SupabaseClient, ws: string, versionId: string, userId: string) {
  const v = await getVersion(db, ws, versionId);
  if (v.status !== "awaiting_approval") throw new Error("A versão não está aguardando aprovação.");
  const { skill } = await getSkill(db, ws, v.skill_id);
  await checkDependencies(db, ws, skill.slug, v.content);
  const approval = await pendingApproval(db, ws, versionId);
  if (!approval || !await consumeApproval(db, ws, approval.id, approvalOf(v))) throw new Error("Publicação sem aprovação válida.");
  await publishNow(db, ws, versionId, userId);
}

/** Volta ao conteúdo de uma versão que já vigorou, como versão nova: a trilha não é reescrita. */
export async function rollbackSkill(db: SupabaseClient, ws: string, versionId: string, userId: string) {
  const old = await getVersion(db, ws, versionId);
  if (old.status !== "superseded" || !old.published_at) throw new Error("Só dá para voltar a uma versão que já foi publicada.");
  const { skill, versions } = await getSkill(db, ws, old.skill_id);
  await checkDependencies(db, ws, skill.slug, parseSpec(old.content));
  const id = await insertVersion(db, ws, old.skill_id, versions[0].number + 1, old.content, userId,
    { status: "awaiting_approval", restored_from: old.number, test_result: old.test_result });
  await publishNow(db, ws, id, userId);
  return id;
}

/** Suspende a Skill inteira: nada novo roda, pendências são canceladas e aprovações revogadas. */
export async function suspendSkill(db: SupabaseClient, ws: string, skillId: string) {
  const { versions } = await getSkill(db, ws, skillId);
  must(await db.from("skills").update({ suspended_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", skillId));
  must(await db.from("skill_versions").update({ status: "suspended" }).eq("workspace_id", ws).eq("skill_id", skillId).eq("status", "published"));
  must(await db.from("approvals").update({ status: "revoked" }).eq("workspace_id", ws).eq("action_kind", "skill.publish")
    .in("subject", versions.map((v) => v.id)).in("status", ["pending", "approved"]));
  const open = must(await db.from("agent_tasks").select("id,input").eq("workspace_id", ws).eq("kind", "skill.run")
    .in("status", ["queued", "running", "waiting_human", "waiting_approval"]).limit(500)) as { id: string; input: { skillId?: string } }[];
  for (const t of open) if (t.input?.skillId === skillId) await cancelTask(db, ws, t.id);
}

export async function resumeSkill(db: SupabaseClient, ws: string, skillId: string, userId: string) {
  const { versions } = await getSkill(db, ws, skillId);
  const suspended = versions.find((v) => v.status === "suspended");
  if (suspended) await publishNow(db, ws, suspended.id, userId);
  else must(await db.from("skills").update({ suspended_at: null }).eq("workspace_id", ws).eq("id", skillId));
}

/** Coloca a execução na fila do runtime, presa à versão. Entrada inválida nem vira tarefa. */
export async function requestRun(db: SupabaseClient, ws: string, versionId: string, input: unknown, o: { userId: string | null; dryRun: boolean; dedupeKey?: string }) {
  const v = await getVersion(db, ws, versionId);
  if (!o.dryRun && v.status !== "published") throw new Error("Só a versão publicada executa de verdade. Use o teste.");
  const parsed = inputSchema(v.content).safeParse(input);
  if (!parsed.success) throw new Error(`Entrada inválida: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "entrada"}: ${i.message}`).join("; ")}`);
  return createTask(db, ws, {
    agent: v.content.agent, kind: "skill.run", title: `${o.dryRun ? "Teste" : "Skill"}: ${v.content.name} v${v.number}`,
    input: { skillId: v.skill_id, versionId, input: parsed.data, dryRun: o.dryRun }, createdBy: o.userId, dedupeKey: o.dedupeKey,
  });
}
