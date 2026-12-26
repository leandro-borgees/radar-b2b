import { NextResponse, type NextRequest } from "next/server";
import { appUrl } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { frameAncestors, normalizeHost, rewritePath } from "./hosts";
import { validVisitor, VISITOR_COOKIE } from "./variant";

/** Nas páginas de campanha, identificador aleatório próprio: mantém o visitante na mesma variante. */
function visitorId(request: NextRequest, headers: Headers) {
  if (!/\/campanha\//.test(request.nextUrl.pathname) || validVisitor(request.cookies.get(VISITOR_COOKIE)?.value)) return null;
  const id = crypto.randomUUID();
  // O primeiro render já precisa enxergar o identificador.
  headers.set("cookie", [headers.get("cookie"), `${VISITOR_COOKIE}=${id}`].filter(Boolean).join("; "));
  return id;
}
const keep = (response: NextResponse, id: string | null) => {
  if (id) response.cookies.set(VISITOR_COOKIE, id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 90 * 86_400 });
  return response;
};

async function embedHeader(response: NextResponse, workspaceId: string) {
  const { data } = await adminClient().from("domains").select("host").eq("workspace_id", workspaceId).eq("allow_embed", true);
  response.headers.set("Content-Security-Policy", frameAncestors((data ?? []).map((d) => d.host)));
  return response;
}

/**
 * Para o src/proxy.ts chamar antes da sessão. Devolve null quando a requisição
 * não é do site público.
 */
export async function siteProxy(request: NextRequest): Promise<NextResponse | null> {
  const headers = new Headers(request.headers);
  headers.delete("x-radar-domain");
  const visitor = visitorId(request, headers);
  const { pathname } = request.nextUrl;
  const host = normalizeHost(request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "");

  if (host && host !== normalizeHost(appUrl())) {
    const { data } = await adminClient().from("domains").select("workspace_id, workspaces(slug)")
      .eq("host", host).not("verified_at", "is", null).maybeSingle();
    if (data) {
      const slug = (data.workspaces as unknown as { slug: string }).slug;
      const path = rewritePath(slug, pathname);
      if (!path) return null;
      headers.set("x-radar-domain", "1");
      const url = request.nextUrl.clone();
      url.pathname = path;
      return embedHeader(keep(NextResponse.rewrite(url, { request: { headers } }), visitor), data.workspace_id);
    }
  }
  const slug = /^\/s\/([a-z0-9-]{2,40})(\/|$)/.exec(pathname)?.[1];
  if (!slug) return null;
  const response = keep(NextResponse.next({ request: { headers } }), visitor);
  const { data: ws } = await adminClient().from("workspaces").select("id").eq("slug", slug).maybeSingle();
  if (ws) return embedHeader(response, ws.id);
  response.headers.set("Content-Security-Policy", frameAncestors([]));
  return response;
}
