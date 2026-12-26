"use server";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { uuid } from "@/modules/crm/schemas";
import { audit } from "@/modules/crm/server";
import { CATEGORY_KEYS, executePurge, PURGE_KIND, purgePolicy, requestPurge } from "@/modules/privacy/retention";
import { anonymizeSubject, correctSubject } from "@/modules/privacy/service";

const PATH = "/configuracoes/privacidade";
const text = (max: number) => z.string().trim().max(max);
const correction = z.object({
  name: text(160).min(2), job_title: text(120), phone: text(30), email: z.union([z.literal(""), z.email()]),
});

export async function correct(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const id = uuid.parse(form.get("id")), page = `${PATH}/${id}`;
  const v = correction.safeParse(Object.fromEntries(form));
  if (!v.success) fail(page, "Confira nome, e-mail e telefone.");
  let changed: string[] = [];
  try {
    const d = v.data!;
    changed = await correctSubject(adminClient(), ctx.workspace.id, id,
      { name: d.name, job_title: d.job_title || null, email: d.email || null, phone: d.phone || null });
  } catch (e) {
    console.error("correção do titular", e instanceof Error ? e.message : e);
    fail(page, "Não foi possível corrigir. Confira os dados.");
  }
  // Só os nomes dos campos: a auditoria não guarda o dado pessoal.
  await audit(ctx, "privacy_correct", "contacts", id, { campos: changed });
  done(page, "Dados corrigidos.");
}

export async function anonymize(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const id = uuid.parse(form.get("id")), page = `${PATH}/${id}`;
  if (String(form.get("confirm")).trim() !== "ANONIMIZAR") fail(page, "Digite ANONIMIZAR para confirmar.");
  let counts: Record<string, number> = {};
  try {
    const aliases = String(form.get("aliases") ?? "").slice(0, 300).split(/[;,]/).map((a) => a.trim()).filter(Boolean);
    counts = await anonymizeSubject(adminClient(), ctx.workspace.id, id, { removeFiles: form.get("files") === "on", aliases });
  } catch (e) {
    console.error("anonimização", e instanceof Error ? e.message : e);
    fail(page, "A anonimização não terminou. Repita a operação.");
  }
  await audit(ctx, "privacy_anonymize", "contacts", id, counts);
  done(page, "Titular anonimizado. A supressão de contato foi mantida.");
}

export async function saveRetention(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const months = Number(form.get("months") || 0);
  if (months !== 0 && !(Number.isInteger(months) && months >= 6 && months <= 120)) fail(PATH, "Use 0 (desligado) ou de 6 a 120 meses.");
  const found = await ctx.supabase.from("radar_settings").select("channels").eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (found.error) fail(PATH, "Não foi possível salvar.");
  const current = found.data?.channels as { privacy?: object } | undefined;
  const channels = { ...(current ?? {}), privacy: { ...current?.privacy, retention_months: months || null } };
  const { error } = await ctx.supabase.from("radar_settings")
    .upsert({ workspace_id: ctx.workspace.id, channels }, { onConflict: "workspace_id" });
  if (error) fail(PATH, "Não foi possível salvar.");
  await audit(ctx, "privacy_retention", "radar_settings", null, { meses: months });
  done(PATH, months ? "Retenção salva. Nada é apagado automaticamente." : "Retenção desligada.");
}

export async function savePurgePolicy(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const purge: Record<string, number> = {};
  for (const key of CATEGORY_KEYS) {
    const n = Number(form.get(key) || 0);
    if (n !== 0 && !(Number.isInteger(n) && n >= 1 && n <= 120)) fail(PATH, "Use 0 (desligado) ou de 1 a 120 meses.");
    if (n) purge[key] = n;
  }
  const found = await ctx.supabase.from("radar_settings").select("channels").eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (found.error) fail(PATH, "Não foi possível salvar.");
  const current = found.data?.channels as { privacy?: object } | undefined;
  const { error } = await ctx.supabase.from("radar_settings").upsert(
    { workspace_id: ctx.workspace.id, channels: { ...(current ?? {}), privacy: { ...current?.privacy, purge } } }, { onConflict: "workspace_id" });
  if (error) fail(PATH, "Não foi possível salvar.");
  await audit(ctx, "privacy_purge_policy", "radar_settings", null, purge);
  done(PATH, "Prazos salvos. Nada é apagado sem prévia e aprovação.");
}

export async function saveAdsConsent(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const required = form.get("required") === "on";
  const found = await ctx.supabase.from("radar_settings").select("channels").eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (found.error) fail(PATH, "Não foi possível salvar.");
  const current = found.data?.channels as { privacy?: object } | undefined;
  const { error } = await ctx.supabase.from("radar_settings").upsert(
    { workspace_id: ctx.workspace.id, channels: { ...(current ?? {}), privacy: { ...current?.privacy, ads_require_marketing: required } } },
    { onConflict: "workspace_id" });
  if (error) fail(PATH, "Não foi possível salvar.");
  await audit(ctx, "privacy_ads_consent", "radar_settings", null, { exige_marketing: required });
  done(PATH, "Regra de conversões salva.");
}

export async function previewExpiry() {
  const ctx = await requireContext(["owner"]);
  const found = await ctx.supabase.from("radar_settings").select("channels").eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (found.error) fail(PATH, "Não foi possível gerar a prévia.");
  const policy = purgePolicy(found.data?.channels);
  if (!Object.keys(policy).length) fail(PATH, "Todas as categorias estão desligadas.");
  let id: string | null = null;
  try {
    id = await requestPurge(adminClient(), ctx.workspace.id, policy);
  } catch (e) {
    console.error("prévia do expurgo", e instanceof Error ? e.message : e);
    fail(PATH, "Não foi possível gerar a prévia.");
  }
  done(PATH, id ? "Prévia pronta. Confira as quantidades antes de aprovar." : "Nada vencido pelos prazos atuais.");
}

/** Aprova (com o hash do que foi mostrado) e executa. A aprovação vale uma vez. */
export async function approveExpiry(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const id = uuid.parse(form.get("id"));
  if (String(form.get("confirm")).trim() !== "EXPURGAR") fail(PATH, "Digite EXPURGAR para confirmar.");
  const found = await ctx.supabase.from("approvals").select("status,action_kind").eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle();
  if (found.data?.action_kind !== PURGE_KIND) fail(PATH, "Prévia não encontrada.");
  if (found.data!.status === "pending") {
    const decided = await ctx.supabase.rpc("decide_approval", { p_id: id, p_approve: true, p_hash: String(form.get("hash")) });
    if (decided.error || decided.data !== true) fail(PATH, "A prévia venceu ou mudou. Gere outra.");
  }
  let result: Awaited<ReturnType<typeof executePurge>> = null;
  try {
    result = await executePurge(adminClient(), ctx.workspace.id, id, ctx.user.id);
  } catch (e) {
    console.error("expurgo", e instanceof Error ? e.message : e);
    fail(PATH, "O expurgo não terminou. Gere uma nova prévia.");
  }
  if (!result) fail(PATH, "A prévia já foi usada ou venceu. Gere outra.");
  if (result!.failed.length) fail(PATH, "Parte do expurgo falhou. Veja a auditoria e gere uma nova prévia.");
  done(PATH, "Expurgo concluído e registrado na auditoria.");
}
