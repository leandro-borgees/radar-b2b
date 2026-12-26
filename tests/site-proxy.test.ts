import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/env", () => ({ appUrl: () => "https://app.exemplo.com.br" }));
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    from: (table: string) => {
      const chain = {
        select: () => chain, eq: () => chain, not: () => chain,
        maybeSingle: async () => ({ data: table === "domains" ? { workspace_id: "w", workspaces: { slug: "geo" } } : { id: "w" } }),
        then: (resolve: (v: { data: unknown[] }) => void) => resolve({ data: [] }),
      };
      return chain;
    },
  }),
}));

const { siteProxy } = await import("@/modules/site/proxy");
const call = (url: string, cookie?: string) =>
  siteProxy(new NextRequest(url, { headers: { host: new URL(url).host, ...(cookie ? { cookie } : {}) } }));
// O Next repassa os cabeçalhos alterados da requisição neste formato.
const forwarded = (r: Response) => r.headers.get("x-middleware-request-cookie") ?? "";

describe("identificador do visitante nas páginas de campanha", () => {
  it.each(["https://app.exemplo.com.br/s/geo/campanha/x", "https://loja.cliente.com.br/campanha/x"])(
    "o primeiro render vê o mesmo identificador que o navegador recebe: %s", async (url) => {
      const r = (await call(url, "outro=1"))!;
      const id = r.cookies.get("radar-v")!.value;
      expect(forwarded(r)).toContain(`radar-v=${id}`);
      expect(forwarded(r)).toContain("outro=1");
    });
  it("não troca identificador válido nem marca outras páginas", async () => {
    const kept = (await call("https://app.exemplo.com.br/s/geo/campanha/x", `radar-v=${crypto.randomUUID()}`))!;
    expect(kept.cookies.get("radar-v")).toBeUndefined();
    expect((await call("https://app.exemplo.com.br/s/geo"))!.cookies.get("radar-v")).toBeUndefined();
  });
});
