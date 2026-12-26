import { cookies } from "next/headers";
import { requireContext } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { exchangeCode } from "@/modules/connectors/google";
import { clientFromEnv } from "@/modules/connectors/jobs";
import { finishConnector, getConnector } from "@/modules/connectors/service";
import { readConnectorState } from "@/modules/connectors/state";

const PAGE = "/configuracoes/conexoes/google";

export async function GET(request: Request) {
  const { workspace } = await requireContext(["owner"]);
  const params = new URL(request.url).searchParams;
  const jar = await cookies();
  const state = readConnectorState(jar.get("connector_oauth")?.value, params.get("state"), workspace.id);
  jar.delete({ name: "connector_oauth", path: "/api/oauth/connectors" });
  const code = params.get("code");
  if (!state || !code) fail(PAGE, "Autorização cancelada ou expirada. Tente de novo.");
  const admin = adminClient();
  const conn = await getConnector(admin, workspace.id, state!.connectionId);
  if (!conn) fail(PAGE, "Conexão não encontrada.");
  let problem = "";
  try {
    const token = await exchangeCode(fetch, clientFromEnv(), {
      code: code!, verifier: state!.verifier, redirectUri: `${appUrl()}/api/oauth/connectors/callback`,
    });
    await finishConnector(admin, conn!, token, fetch);
  } catch (e) {
    problem = e instanceof Error ? e.message : "Falha na autorização.";
  }
  if (problem) fail(PAGE, problem);
  return done(PAGE, "Conta conectada. Escolha o que pode ser lido.");
}
