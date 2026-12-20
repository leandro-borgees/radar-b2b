import { env } from "@/lib/env";
import { GOOGLE_SCOPES } from "@/modules/ads/google";
import { startOAuth } from "../shared";

export async function GET(request: Request) {
  return startOAuth(request, "google_ads", "google", (state, redirectUri) =>
    "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
      client_id: env("GOOGLE_OAUTH_CLIENT_ID"), redirect_uri: redirectUri, response_type: "code",
      scope: GOOGLE_SCOPES.join(" "), access_type: "offline", prompt: "consent", state,
    }));
}
