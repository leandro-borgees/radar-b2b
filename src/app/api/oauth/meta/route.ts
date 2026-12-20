import { env } from "@/lib/env";
import { META_API_VERSION, META_SCOPES } from "@/modules/ads/meta";
import { startOAuth } from "../shared";

export async function GET(request: Request) {
  return startOAuth(request, "instagram_ads", "meta", (state, redirectUri) =>
    `https://www.facebook.com/${META_API_VERSION}/dialog/oauth?` + new URLSearchParams({
      client_id: env("META_APP_ID"), redirect_uri: redirectUri, state, response_type: "code", scope: META_SCOPES.join(","),
    }));
}
