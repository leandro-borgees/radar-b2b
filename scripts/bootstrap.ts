/**
 * Cria a operação oficial Geobrindes (só configuração, sem dados fictícios) e,
 * opcionalmente, convida o proprietário: npm run bootstrap -- --owner email
 * O convite envia e-mail pelo Supabase; a pessoa define a própria senha.
 */
import { adminClient } from "@/lib/supabase/admin";
import { DEFAULT_STAGES } from "@/modules/crm/types";

async function main() {
  const db = adminClient();
  const must = <T>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message);
    return r.data as NonNullable<T>;
  };
  let ws = must(await db.from("workspaces").select("id").eq("slug", "geobrindes").maybeSingle().then((r) => ({ ...r, data: r.data ?? { id: "" } }))) as { id: string };
  if (!ws.id) {
    const org = must(await db.from("organizations").insert({ name: "Geobrindes" }).select("id").single());
    ws = must(await db.from("workspaces").insert({ organization_id: org.id, name: "Geobrindes", slug: "geobrindes" }).select("id").single());
    must(await db.from("funnel_stages").insert(DEFAULT_STAGES.map((s, i) => ({ ...s, position: i + 1, workspace_id: ws.id }))).select("id"));
    must(await db.from("partners").insert({ workspace_id: ws.id, name: "Print Show" }).select("id"));
  }
  const email = process.argv[process.argv.indexOf("--owner") + 1];
  if (process.argv.includes("--owner") && email) {
    const { data, error } = await db.auth.admin.inviteUserByEmail(email);
    if (error) throw new Error(error.message);
    must(await db.from("memberships").upsert({ workspace_id: ws.id, user_id: data.user.id, role: "owner" }, { onConflict: "workspace_id,user_id" }).select("id"));
  }
  console.log(`Workspace Geobrindes pronto: ${ws.id}`);
}
void main();
