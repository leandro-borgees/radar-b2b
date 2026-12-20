import { env } from "@/lib/env";
import { json } from "@/modules/ads/http";
import { metaUrl } from "@/modules/ads/meta";
import { finishOAuth } from "../../shared";

export async function GET(request: Request) {
  return finishOAuth(request, "instagram_ads", "meta", async (code, redirectUri) => {
    const app = { client_id: env("META_APP_ID"), client_secret: env("META_APP_SECRET") };
    const exchange = (params: Record<string, string>) => json<{ access_token: string; expires_in?: number }>(fetch,
      `${metaUrl("oauth/access_token")}?${new URLSearchParams({ ...app, ...params })}`);
    const short = await exchange({ redirect_uri: redirectUri, code });
    const long = await exchange({ grant_type: "fb_exchange_token", fb_exchange_token: short.access_token });
    return {
      access_token: long.access_token,
      expires_at: long.expires_in ? new Date(Date.now() + long.expires_in * 1000).toISOString() : undefined,
    };
  });
}
