"use server";
import { revalidatePath } from "next/cache";
import { requireContext } from "@/lib/auth";
import { newToken, sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { inviteSchema, uuid } from "@/modules/crm/schemas";
import { audit, workspaceMembers } from "@/modules/crm/server";

const PATH = "/configuracoes/equipe";
export type InviteState = { link?: string; error?: string };

/** O link volta só nesta resposta: o token nunca é gravado nem vai para a URL. */
export async function createInvite(_: InviteState, form: FormData): Promise<InviteState> {
  const { supabase, workspace } = await requireContext(["owner"]);
  const v = inviteSchema.safeParse(Object.fromEntries(form));
  if (!v.success) return { error: v.error.issues[0].message };
  const token = newToken();
  const { error } = await supabase.from("invites").insert({
    workspace_id: workspace.id, email: v.data.email, role: v.data.role, partner_id: v.data.partner_id ?? null,
    token_hash: sha256(token), expires_at: new Date(Date.now() + v.data.days * 86_400_000).toISOString(),
  });
  if (error) return { error: "Não foi possível criar o convite." };
  revalidatePath(PATH);
  return { link: `${appUrl().replace(/\/$/, "")}/convite/${token}` };
}

export async function revokeInvite(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const { data, error } = await supabase.from("invites").update({ revoked_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id).eq("id", uuid.parse(form.get("id"))).is("accepted_at", null).select("id");
  if (error || !data?.length) fail(PATH, "Não foi possível revogar o convite.");
  done(PATH, "Convite revogado.");
}

export async function revokeMember(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const id = uuid.parse(form.get("id"));
  const member = (await workspaceMembers(ctx.workspace.id)).find((m) => m.id === id);
  if (!member) return fail(PATH, "Membro não encontrado.");
  // Quem revoga é proprietário e não pode revogar a si mesmo: sempre sobra um.
  if (member.userId === ctx.user.id) fail(PATH, "Você não pode revogar o próprio acesso.");
  const now = new Date().toISOString();
  const { data, error } = await ctx.supabase.from("memberships").update({ revoked_at: now })
    .eq("workspace_id", ctx.workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail(PATH, "Não foi possível revogar o acesso.");
  // Convites pendentes para o mesmo e-mail permitiriam voltar.
  await ctx.supabase.from("invites").update({ revoked_at: now }).eq("workspace_id", ctx.workspace.id)
    .eq("email", member.email.toLowerCase()).is("accepted_at", null).is("revoked_at", null);
  // E os convites que a pessoa criou, que poderiam trazê-la de volta por outro e-mail.
  await ctx.supabase.from("invites").update({ revoked_at: now }).eq("workspace_id", ctx.workspace.id)
    .eq("created_by", member.userId).is("accepted_at", null).is("revoked_at", null);
  await audit(ctx, "revoke_member", "memberships", id, { papel: member.role });
  done(PATH, "Acesso revogado.");
}

export async function savePartner(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const name = String(form.get("name") ?? "").trim().slice(0, 120);
  if (!name) fail(PATH, "Informe o nome do parceiro.");
  const notes = String(form.get("notes") ?? "").trim().slice(0, 1000) || null;
  const id = uuid.safeParse(form.get("id"));
  const { error } = id.success
    ? await supabase.from("partners").update({ name, notes }).eq("workspace_id", workspace.id).eq("id", id.data)
    : await supabase.from("partners").insert({ workspace_id: workspace.id, name, notes });
  if (error) fail(PATH, "Não foi possível salvar o parceiro.");
  done(PATH, "Parceiro salvo.");
}
