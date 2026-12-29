import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { appUrl, env } from "@/lib/env";
import { fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { newState } from "@/modules/ads/oauth";
import { META_API_VERSION } from "@/modules/ads/meta";
import { errorText } from "@/modules/marketing/deliveries";
import { ensureSocialConnection, META_SOCIAL_SCOPES } from "@/modules/marketing/meta-social";

const PAGE = "/configuracoes/conexoes/social";

export async function GET() {
  const { workspace } = await requireContext(["owner"]);
  if (!process.env.META_APP_ID || !process.env.META_APP_SECRET) fail(PAGE, "Aplicativo da Meta não configurado.");
  let problem = "", id = "";
  try { id = (await ensureSocialConnection(adminClient(), workspace.id)).id; } catch (e) { problem = errorText(e); }
  if (problem) fail(PAGE, problem);
  const state = newState(workspace.id, id);
  (await cookies()).set("social_oauth", JSON.stringify(state), {
    httpOnly: true, sameSite: "lax", secure: appUrl().startsWith("https"), path: "/api/oauth/social", maxAge: 600,
  });
  return redirect(`https://www.facebook.com/${META_API_VERSION}/dialog/oauth?` + new URLSearchParams({
    client_id: env("META_APP_ID"), redirect_uri: `${appUrl()}/api/oauth/social/callback`, state: state.state,
    response_type: "code", scope: META_SOCIAL_SCOPES.join(","),
  }));
}
