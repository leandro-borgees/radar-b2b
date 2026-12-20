import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { publishableKey, supabaseUrl } from "@/lib/env";
import { siteProxy } from "@/modules/site/proxy";

export async function proxy(request: NextRequest) {
  // Site público e domínio próprio saem antes da sessão.
  const site = await siteProxy(request);
  if (site) return site;
  let response = NextResponse.next({ request });
  const supabase = createServerClient(supabaseUrl(), publishableKey(), {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const c of list) request.cookies.set(c.name, c.value);
        response = NextResponse.next({ request });
        for (const c of list) response.cookies.set(c.name, c.value, c.options);
      },
    },
  });
  await supabase.auth.getUser();
  // Páginas de aprovação não podem ser emolduradas por terceiros.
  // O app e as páginas de aprovação não podem ser emoldurados por terceiros.
  response.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  return response;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|api/webhooks).*)"] };
