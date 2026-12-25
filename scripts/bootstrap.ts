/**
 * Cria a operação oficial Ageu Brindes (só configuração, sem dados fictícios) e,
 * opcionalmente, convida o proprietário: npm run bootstrap -- --owner email
 * O comando imprime o link de convite; a pessoa define a própria senha nele.
 */
import { newToken, sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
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
    const org = must(await db.from("organizations").insert({ name: "Ageu Brindes" }).select("id").single());
    ws = must(await db.from("workspaces").insert({ organization_id: org.id, name: "Ageu Brindes", slug: "geobrindes" }).select("id").single());
    must(await db.from("funnel_stages").insert(DEFAULT_STAGES.map((s, i) => ({ ...s, position: i + 1, workspace_id: ws.id }))).select("id"));
    must(await db.from("partners").insert({ workspace_id: ws.id, name: "Print Show" }).select("id"));
  }
  const email = process.argv[process.argv.indexOf("--owner") + 1]?.trim().toLowerCase();
  if (process.argv.includes("--owner") && email) {
    // Convite do próprio app: a pessoa define a senha em /convite/[token]. Nenhum e-mail é enviado aqui.
    const token = newToken();
    must(await db.from("invites").insert({
      workspace_id: ws.id, email, role: "owner", token_hash: sha256(token),
      expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    }).select("id"));
    console.log(`Abra este link em até 7 dias (não compartilhe): ${appUrl()}/convite/${token}`);
  }
  console.log(`Workspace Ageu Brindes pronto: ${ws.id}`);
}
void main();
