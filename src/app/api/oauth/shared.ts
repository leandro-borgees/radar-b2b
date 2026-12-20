import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { appUrl } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { checkConnection, getConnection, saveSecret, type AdProvider, type Secret } from "@/modules/ads/connections";
import { newState, OAUTH_COOKIE, readState } from "@/modules/ads/oauth";

const PAGE = "/anuncios/conexoes";
const redirectUri = (slug: string) => `${appUrl()}/api/oauth/${slug}/callback`;

export async function startOAuth(request: Request, provider: AdProvider, slug: string,
  url: (state: string, redirectUri: string) => string) {
  const { workspace } = await requireContext(["owner"]);
  const conn = await getConnection(adminClient(), workspace.id, new URL(request.url).searchParams.get("connection") ?? "");
  if (!conn || conn.provider !== provider) fail(PAGE, "Conexão não encontrada.");
  const state = newState(workspace.id, conn!.id);
  let target = "";
  try {
    target = url(state.state, redirectUri(slug));
  } catch (e) {
    fail(PAGE, e instanceof Error ? e.message : "Configuração de OAuth ausente.");
  }
  (await cookies()).set(OAUTH_COOKIE, JSON.stringify(state), {
    httpOnly: true, sameSite: "lax", secure: appUrl().startsWith("https"), path: "/api/oauth", maxAge: 600,
  });
  return redirect(target);
}

export async function finishOAuth(request: Request, provider: AdProvider, slug: string,
  exchange: (code: string, redirectUri: string) => Promise<Secret>): Promise<Response> {
  const { workspace } = await requireContext(["owner"]);
  const params = new URL(request.url).searchParams;
  const jar = await cookies();
  const state = readState(jar.get(OAUTH_COOKIE)?.value, params.get("state"), workspace.id);
  jar.delete({ name: OAUTH_COOKIE, path: "/api/oauth" });
  const code = params.get("code");
  if (!state || !code) fail(PAGE, "Autorização cancelada ou expirada. Tente de novo.");
  const admin = adminClient();
  const conn = await getConnection(admin, workspace.id, state!.connectionId);
  if (!conn || conn.provider !== provider) fail(PAGE, "Conexão não encontrada.");
  let problem = "";
  try {
    await saveSecret(admin, conn!.id, await exchange(code!, redirectUri(slug)));
    if (await checkConnection(admin, conn!) !== "connected") problem = "Autorizado, mas a verificação falhou. Veja o detalhe.";
  } catch (e) {
    problem = e instanceof Error ? e.message : "Falha na autorização.";
  }
  if (problem) fail(PAGE, problem);
  return done(PAGE, "Conta conectada.");
}
