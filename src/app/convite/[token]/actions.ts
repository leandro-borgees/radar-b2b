"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WORKSPACE_COOKIE } from "@/lib/auth";
import { sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { userClient } from "@/lib/supabase/server";
import { findPendingInvite } from "@/modules/crm/invite";
import { audit } from "@/modules/crm/server";

const credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("E-mail inválido.")),
  password: z.string().min(8, "A senha precisa de ao menos 8 caracteres.").max(72),
});

async function open(form: FormData) {
  const token = String(form.get("token") ?? "");
  const invite = await findPendingInvite(token);
  if (!invite) return fail("/login", "Convite inválido, expirado ou já utilizado.");
  return { token, invite, path: `/convite/${token}` };
}
async function authInput(form: FormData) {
  const ctx = await open(form);
  const { data: allowed } = await adminClient().rpc("hit_rate_limit",
    { p_bucket: `invite:${sha256(ctx.token)}`, p_max: 10, p_window_seconds: 600 });
  if (allowed !== true) fail(ctx.path, "Muitas tentativas. Aguarde alguns minutos.");
  const v = credentials.safeParse(Object.fromEntries(form));
  if (!v.success) return fail(ctx.path, v.error.issues[0].message);
  return { ...ctx, ...v.data };
}

export async function inviteSignIn(form: FormData) {
  const { path, email, password } = await authInput(form);
  const { error } = await (await userClient()).auth.signInWithPassword({ email, password });
  if (error) fail(path, "E-mail ou senha inválidos.");
  redirect(path);
}

export async function inviteSignUp(form: FormData) {
  const { path, invite, email, password } = await authInput(form);
  if (email !== invite.email) fail(path, "Use o mesmo e-mail que recebeu o convite.");
  const { error } = await (await userClient()).auth.signUp({
    email, password, options: { emailRedirectTo: `${appUrl().replace(/\/$/, "")}${path}/confirmar` },
  });
  if (error) fail(path, "Não foi possível criar o acesso. Se você já tem conta, entre com ela.");
  done(path, "Confira seu e-mail para confirmar o acesso. Se você já tem conta, entre com ela.");
}

export async function inviteSignOut(form: FormData) {
  const { path } = await open(form);
  await (await userClient()).auth.signOut();
  redirect(path);
}

export async function acceptInvite(form: FormData) {
  const { invite, path } = await open(form);
  const { data: { user } } = await (await userClient()).auth.getUser();
  if (!user?.email_confirmed_at || user.email?.toLowerCase() !== invite.email) {
    fail(path, "Entre com o e-mail convidado e confirmado.");
  }
  const userId = user!.id;
  const db = adminClient();
  const now = new Date().toISOString();
  // Trava de uso único: só uma requisição consegue marcar o aceite.
  const lock = await db.from("invites").update({ accepted_at: now }).eq("id", invite.id)
    .is("accepted_at", null).is("revoked_at", null).gt("expires_at", now).select("id");
  if (lock.error || !lock.data?.length) fail("/login", "Convite inválido, expirado ou já utilizado.");
  const release = () => db.from("invites").update({ accepted_at: null }).eq("id", invite.id);

  const current = await db.from("memberships").select("id,revoked_at")
    .eq("workspace_id", invite.workspaceId).eq("user_id", userId).maybeSingle();
  if (current.error) { await release(); fail(path, "Não foi possível aceitar. Tente novamente."); }
  if (current.data && !current.data.revoked_at) {
    await release();
    fail(path, "Você já participa desta operação. Peça ao proprietário para revogar o acesso antes de mudar o papel.");
  }
  const access = { role: invite.role, partner_id: invite.partnerId, revoked_at: null };
  const saved = current.data
    ? await db.from("memberships").update(access).eq("id", current.data.id)
    : await db.from("memberships").insert({ ...access, workspace_id: invite.workspaceId, user_id: userId });
  if (saved.error) { await release(); fail(path, "Não foi possível aceitar. Tente novamente."); }
  await audit({ workspace: { id: invite.workspaceId }, user: { id: userId } }, "accept_invite", "invites", invite.id, { papel: invite.role });
  (await cookies()).set(WORKSPACE_COOKIE, invite.workspaceId, { httpOnly: true, sameSite: "lax", path: "/" });
  redirect("/inicio");
}
