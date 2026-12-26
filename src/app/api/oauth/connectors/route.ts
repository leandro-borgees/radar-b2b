import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { appUrl, env, flag } from "@/lib/env";
import { fail } from "@/lib/flash";
import { newToken } from "@/lib/crypto";
import { adminClient } from "@/lib/supabase/admin";
import { authorizeUrl, isService, isWriteService } from "@/modules/connectors/google";
import { ensureConnector } from "@/modules/connectors/service";

const PAGE = "/configuracoes/conexoes/google";

export async function GET(request: Request) {
  const { workspace } = await requireContext(["owner"]);
  const service = new URL(request.url).searchParams.get("servico") ?? "";
  if (!isService(service) && !isWriteService(service)) return fail(PAGE, "Serviço desconhecido.");
  if (isWriteService(service) && !flag("ALLOW_LIVE_GOOGLE_WRITES")) return fail(PAGE, "Escrita no Google desligada (ALLOW_LIVE_GOOGLE_WRITES).");
  if (!process.env.GOOGLE_OAUTH_CLIENT_ID || !process.env.GOOGLE_OAUTH_CLIENT_SECRET) fail(PAGE, "OAuth do Google não configurado.");
  let conn: Awaited<ReturnType<typeof ensureConnector>> | undefined, problem = "";
  try { conn = await ensureConnector(adminClient(), workspace.id, service); } catch (e) { problem = e instanceof Error ? e.message : "Falha."; }
  if (!conn) return fail(PAGE, problem);
  const state = newToken(), verifier = `${newToken()}${newToken()}`;
  (await cookies()).set("connector_oauth", JSON.stringify({ state, verifier, workspaceId: workspace.id, connectionId: conn.id }), {
    httpOnly: true, sameSite: "lax", secure: appUrl().startsWith("https"), path: "/api/oauth/connectors", maxAge: 600,
  });
  return redirect(authorizeUrl({
    service, clientId: env("GOOGLE_OAUTH_CLIENT_ID"), redirectUri: `${appUrl()}/api/oauth/connectors/callback`, state, verifier,
  }));
}
