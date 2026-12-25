"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { sweepNotice } from "@/modules/crm/protection";
import { exceptionSchema, protectedSchema, uuid } from "@/modules/crm/schemas";
import { audit, parse } from "@/modules/crm/server";

const PATH = "/configuracoes/carteira";
const managers = () => requireContext(["owner", "commercial_manager"]);

export async function saveProtected(form: FormData) {
  const { supabase, workspace } = await managers();
  const v = parse(protectedSchema, form, PATH);
  const row = {
    company_name: v.company_name, document: v.document ?? null, domain: v.domain ?? null,
    aliases: v.aliases, rules: v.rules ?? null, partner_id: v.partner_id ?? null,
  };
  const id = uuid.safeParse(form.get("id"));
  // Auditoria pelo gatilho audit_protected.
  const { data, error } = id.success
    ? await supabase.from("protected_accounts").update(row).eq("workspace_id", workspace.id).eq("id", id.data).select("id")
    : await supabase.from("protected_accounts").insert({ ...row, workspace_id: workspace.id }).select("id");
  if (error || !data?.length) fail(PATH, "Não foi possível salvar a conta.");
  done(PATH, `Conta salva.${await sweepNotice(supabase, adminClient, workspace.id)}`);
}

export async function setProtectedActive(form: FormData) {
  const { supabase, workspace } = await managers();
  const { data, error } = await supabase.from("protected_accounts").update({ active: form.get("active") === "1" })
    .eq("workspace_id", workspace.id).eq("id", uuid.parse(form.get("id"))).select("id");
  if (error || !data?.length) fail(PATH, "Não foi possível alterar a conta.");
  const notice = form.get("active") === "1" ? await sweepNotice(supabase, adminClient, workspace.id) : "";
  done(PATH, `Conta atualizada.${notice}`);
}

export async function grantException(form: FormData) {
  const ctx = await managers();
  const v = parse(exceptionSchema, form, PATH);
  const { error } = await ctx.supabase.from("protection_exceptions").insert({
    workspace_id: ctx.workspace.id, company_id: v.company_id, justification: v.justification,
    expires_at: new Date(Date.now() + v.days * 86_400_000).toISOString(),
  });
  if (error) fail(PATH, "Não foi possível registrar a exceção.");
  await audit(ctx, "protection_exception", "companies", v.company_id, { justificativa: v.justification, dias: v.days });
  done(PATH, "Exceção registrada.");
}

export async function endException(form: FormData) {
  const ctx = await managers();
  const id = uuid.parse(form.get("id"));
  const { data, error } = await ctx.supabase.from("protection_exceptions").update({ expires_at: new Date().toISOString() })
    .eq("workspace_id", ctx.workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(PATH, "Não foi possível encerrar a exceção.");
  done(PATH, `Exceção encerrada.${await sweepNotice(ctx.supabase, adminClient, ctx.workspace.id)}`);
}
