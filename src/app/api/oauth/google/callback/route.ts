import { env } from "@/lib/env";
import { json } from "@/modules/ads/http";
import { finishOAuth } from "../../shared";

export async function GET(request: Request) {
  return finishOAuth(request, "google_ads", "google", async (code, redirectUri) => {
    const t = await json<{ refresh_token?: string; scope?: string }>(fetch, "https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: env("GOOGLE_OAUTH_CLIENT_ID"), client_secret: env("GOOGLE_OAUTH_CLIENT_SECRET"),
        code, grant_type: "authorization_code", redirect_uri: redirectUri,
      }),
    });
    if (!t.refresh_token) throw new Error("O Google não devolveu o token de atualização.");
    return { refresh_token: t.refresh_token, scope: t.scope };
  });
}
