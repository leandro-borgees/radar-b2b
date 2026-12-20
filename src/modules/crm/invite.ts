import "server-only";
import { sha256 } from "@/lib/crypto";
import type { Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { inviteState } from "./util";

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;

/** Página pública: o workspace e o papel saem do convite localizado pelo hash, nunca do cliente. */
export async function findPendingInvite(token: string) {
  if (!TOKEN_PATTERN.test(token)) return null;
  const { data, error } = await adminClient().from("invites")
    .select("id,workspace_id,email,role,partner_id,expires_at,accepted_at,revoked_at,workspaces(name)")
    .eq("token_hash", sha256(token)).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || inviteState(data) !== "pending") return null;
  return {
    id: data.id as string, workspaceId: data.workspace_id as string, email: (data.email as string).toLowerCase(),
    role: data.role as Role, partnerId: data.partner_id as string | null,
    workspaceName: (data.workspaces as unknown as { name: string }).name,
  };
}
