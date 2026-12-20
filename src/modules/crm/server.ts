import "server-only";
import { fail } from "@/lib/flash";
import type { Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import type { z } from "zod";

/** audit_log não aceita INSERT pelo usuário: grava pelo servidor, com workspace resolvido no servidor. */
export async function audit(ctx: { workspace: { id: string }; user: { id: string } },
  action: string, entity: string, entityId: string | null, detail: Record<string, unknown> = {}) {
  const { error } = await adminClient().from("audit_log").insert({
    workspace_id: ctx.workspace.id, actor_id: ctx.user.id, action, entity, entity_id: entityId, detail,
  });
  if (error) console.error("Falha ao auditar", action, error.message);
}

export type Member = { id: string; userId: string; role: Role; partnerId: string | null; revokedAt: string | null; email: string };
/** E-mails vivem em auth.users; consulta de servidor restrita ao workspace informado. */
export async function workspaceMembers(workspaceId: string): Promise<Member[]> {
  const db = adminClient();
  const { data, error } = await db.from("memberships")
    .select("id,user_id,role,partner_id,revoked_at").eq("workspace_id", workspaceId).order("created_at");
  if (error) throw new Error(error.message);
  return Promise.all((data ?? []).map(async (m) => ({
    id: m.id as string, userId: m.user_id as string, role: m.role as Role,
    partnerId: m.partner_id as string | null, revokedAt: m.revoked_at as string | null,
    email: (await db.auth.admin.getUserById(m.user_id)).data.user?.email ?? "(sem e-mail)",
  })));
}
export const commercialMembers = async (workspaceId: string) =>
  (await workspaceMembers(workspaceId)).filter((m) => !m.revokedAt && ["owner", "commercial_manager", "sales"].includes(m.role));

/** Valida o formulário ou volta para `path` com a primeira mensagem de erro. */
export function parse<T extends z.ZodType>(schema: T, form: FormData, path: string): z.output<T> {
  const r = schema.safeParse(Object.fromEntries(form));
  if (!r.success) return fail(path, r.error.issues[0]?.message ?? "Dados inválidos.");
  return r.data;
}
