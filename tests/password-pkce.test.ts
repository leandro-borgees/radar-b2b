import { createServerClient } from "@supabase/ssr";
import { describe, expect, it } from "vitest";

// Cliente real do Supabase com rede falsa: a rota de retorno depende de o SDK
// devolver redirectType "recovery" a partir do cookie gravado no pedido.
describe("fluxo PKCE de recuperação", () => {
  it("devolve redirectType 'recovery' em um cliente novo com os mesmos cookies", async () => {
    const jar = new Map<string, string>();
    let sent: { code_verifier?: string } = {};
    const user = { id: "u1", aud: "authenticated" };
    const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const fakeFetch: typeof fetch = async (input, init) => {
      const token = String(input).includes("/token?grant_type=pkce");
      if (token) sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify(token ? {
        access_token: `${part({ alg: "HS256" })}.${part({ sub: "u1", exp: 4102444800 })}.c2ln`,
        refresh_token: "r", expires_in: 3600, token_type: "bearer", user,
      } : {}), { status: 200, headers: { "content-type": "application/json" } });
    };
    const client = () => createServerClient("https://x.supabase.test", "chave-publica", {
      cookies: {
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        setAll: (list) => {
          for (const c of list) {
            if (!c.value || c.options.maxAge === 0) jar.delete(c.name);
            else jar.set(c.name, c.value);
          }
        },
      },
      global: { fetch: fakeFetch },
    });

    await client().auth.resetPasswordForEmail("a@exemplo.test", { redirectTo: "https://app.exemplo.test/senha/confirmar" });
    expect([...jar.keys()].some((k) => k.includes("code-verifier"))).toBe(true);
    const { data, error } = await client().auth.exchangeCodeForSession("codigo");
    expect(error).toBeNull();
    expect((data as { redirectType?: string }).redirectType).toBe("recovery");
    expect(sent.code_verifier).toBeTruthy();
    expect(sent.code_verifier).not.toContain("/");
  });
});
