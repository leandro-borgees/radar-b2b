"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { errorText } from "@/modules/marketing/deliveries";
import { disconnectSocial, selectPage, socialConnection } from "@/modules/marketing/meta-social";

const PAGE = "/configuracoes/conexoes/social";

export async function selectPageAction(form: FormData) {
  const { workspace } = await requireContext(["owner"]);
  const db = adminClient();
  let problem = "";
  try {
    const conn = await socialConnection(db, workspace.id);
    const res = conn ? await selectPage(db, conn, String(form.get("page_id") ?? ""), fetch) : { error: "Conexão não encontrada." };
    if ("error" in res) problem = res.error!;
  } catch (e) { problem = errorText(e); }
  if (problem) fail(PAGE, problem);
  done(PAGE, "Página selecionada. Autorizações anteriores para outra conta deixam de valer.");
}

export async function disconnectAction() {
  const { workspace } = await requireContext(["owner"]);
  const db = adminClient();
  const conn = await socialConnection(db, workspace.id);
  if (!conn) fail(PAGE, "Conexão não encontrada.");
  await disconnectSocial(db, conn!);
  done(PAGE, "Desconectado aqui: token apagado e autorizações pendentes retiradas. Para encerrar também na Meta, remova o aplicativo nas configurações da conta.");
}
