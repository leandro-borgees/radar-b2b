import { env } from "@/lib/env";
import { META_LEAD_SCOPES } from "@/modules/ads/leads";
import { META_API_VERSION, META_SCOPES } from "@/modules/ads/meta";
import { startOAuth } from "../shared";

export async function GET(request: Request) {
  const leads = new URL(request.url).searchParams.get("leads") === "1";
  const scopes = leads ? [...META_SCOPES, ...META_LEAD_SCOPES] : META_SCOPES;
  return startOAuth(request, "instagram_ads", "meta", (state, redirectUri) =>
    `https://www.facebook.com/${META_API_VERSION}/dialog/oauth?` + new URLSearchParams({
      client_id: env("META_APP_ID"), redirect_uri: redirectUri, state, response_type: "code", scope: scopes.join(","),
    }));
}
