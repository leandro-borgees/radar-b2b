import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { userClient } from "@/lib/supabase/server";
import type { Role } from "@/lib/roles";

export type Workspace = {
  id: string; name: string; slug: string; timezone: string;
  brand: Record<string, string>; commercial_rules: Record<string, number>;
};
export const WORKSPACE_COOKIE = "ws";

/**
 * Resolve usuário, workspace e papel no servidor. O cookie só escolhe entre os
 * vínculos do próprio usuário; nunca concede acesso.
 */
export async function requireContext(roles?: readonly Role[]) {
  const supabase = await userClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data, error } = await supabase
    .from("memberships")
    .select("role, partner_id, workspaces(id,name,slug,timezone,brand,commercial_rules)")
    .eq("user_id", user.id)
    .is("revoked_at", null);
  if (error) throw new Error(error.message);
  const list = (data ?? []).map((m) => ({
    role: m.role as Role,
    partnerId: m.partner_id as string | null,
    workspace: m.workspaces as unknown as Workspace,
  }));
  if (!list.length) redirect("/sem-acesso");
  const chosen = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  const current = list.find((m) => m.workspace.id === chosen) ?? list[0];
  if (roles && !roles.includes(current.role)) notFound();
  return { supabase, user, ...current, workspaces: list.map((m) => m.workspace) };
}
