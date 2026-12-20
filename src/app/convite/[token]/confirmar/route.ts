import { redirect } from "next/navigation";
import { userClient } from "@/lib/supabase/server";
import { TOKEN_PATTERN } from "@/modules/crm/invite";

/** Retorno do e-mail de confirmação do Supabase (fluxo PKCE). */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!TOKEN_PATTERN.test(token)) return new Response("Convite inválido.", { status: 404 });
  const code = new URL(request.url).searchParams.get("code");
  const failed = !code || (await (await userClient()).auth.exchangeCodeForSession(code)).error;
  redirect(`/convite/${token}${failed ? `?erro=${encodeURIComponent("Entre com seu e-mail e senha para continuar.")}` : ""}`);
}
