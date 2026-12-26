import { cookies } from "next/headers";
import { requireContext } from "@/lib/auth";
import { appUrl, env } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { json } from "@/modules/ads/http";
import { metaUrl } from "@/modules/ads/meta";
import { readState } from "@/modules/ads/oauth";
import { errorText } from "@/modules/marketing/deliveries";
import { finishSocialConnection, socialConnection } from "@/modules/marketing/meta-social";

const PAGE = "/configuracoes/conexoes/social";

export async function GET(request: Request) {
  const { workspace } = await requireContext(["owner"]);
  const params = new URL(request.url).searchParams;
  const jar = await cookies();
  const state = readState(jar.get("social_oauth")?.value, params.get("state"), workspace.id);
  jar.delete({ name: "social_oauth", path: "/api/oauth/social" });
  const code = params.get("code");
  if (!state || !code) fail(PAGE, "Autorização cancelada ou expirada. Tente de novo.");
  const admin = adminClient();
  const conn = await socialConnection(admin, workspace.id);
  if (!conn || conn.id !== state!.connectionId) fail(PAGE, "Conexão não encontrada.");
  let problem = "";
  try {
    const app = { client_id: env("META_APP_ID"), client_secret: env("META_APP_SECRET") };
    const exchange = (extra: Record<string, string>) => json<{ access_token: string; expires_in?: number }>(fetch,
      `${metaUrl("oauth/access_token")}?${new URLSearchParams({ ...app, ...extra })}`);
    const short = await exchange({ redirect_uri: `${appUrl()}/api/oauth/social/callback`, code: code! });
    const long = await exchange({ grant_type: "fb_exchange_token", fb_exchange_token: short.access_token });
    const missing = await finishSocialConnection(admin, conn!, {
      access_token: long.access_token,
      expires_at: long.expires_in ? new Date(Date.now() + long.expires_in * 1000).toISOString() : undefined,
    }, fetch);
    if (missing.length) problem = `Permissões ausentes: ${missing.join(", ")}`;
  } catch (e) {
    problem = errorText(e);
  }
  if (problem) fail(PAGE, problem);
  return done(PAGE, "Conta conectada. Escolha a Página.");
}
