"use server";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { uuid } from "@/modules/crm/schemas";
import { audit } from "@/modules/crm/server";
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
    counts = await anonymizeSubject(adminClient(), ctx.workspace.id, id);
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
  const channels = { ...(found.data?.channels as object ?? {}), privacy: { retention_months: months || null } };
  const { error } = await ctx.supabase.from("radar_settings")
    .upsert({ workspace_id: ctx.workspace.id, channels }, { onConflict: "workspace_id" });
  if (error) fail(PATH, "Não foi possível salvar.");
  await audit(ctx, "privacy_retention", "radar_settings", null, { meses: months });
  done(PATH, months ? "Retenção salva. Nada é apagado automaticamente." : "Retenção desligada.");
}
