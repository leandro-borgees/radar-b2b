import { describe, expect, it } from "vitest";
import { lastTests, probe, providerViews, withTest } from "../src/modules/setup/providers";

const view = (env: Record<string, string>, connections: { provider: string; status: string }[] = [], failed?: string) =>
  Object.fromEntries(providerViews(env, connections, failed).map((p) => [p.key, p]));

describe("configuração guiada por provedor", () => {
  it("sem nada: não conectado, com os nomes do que falta e sem teste", () => {
    const v = view({});
    expect(Object.values(v).map((p) => p.status)).toEqual(Array(8).fill("nao_conectado"));
    expect(v.resend.missing).toEqual(["RESEND_API_KEY"]);
    expect(Object.values(v).some((p) => p.testable)).toBe(false);
  });

  it("chave sem trava de envio é simulado; com trava e https é configurado", () => {
    const env = { RESEND_API_KEY: "re_segredo", APP_ENCRYPTION_KEY: "k", NEXT_PUBLIC_APP_URL: "https://app.invalid" };
    expect(view(env).resend).toMatchObject({ status: "simulado", testable: true });
    expect(view({ ...env, ALLOW_LIVE_SEND: "true" }).resend.status).toBe("configurado");
    expect(JSON.stringify(view(env))).not.toContain("re_segredo");
  });

  it("conexão salva: erro é falha; conectada sem envio real é simulado", () => {
    const env = { WHATSAPP_APP_SECRET: "a", WHATSAPP_VERIFY_TOKEN: "b", APP_ENCRYPTION_KEY: "k" };
    expect(view(env, [{ provider: "whatsapp", status: "error" }]).whatsapp.status).toBe("falha");
    expect(view(env, [{ provider: "whatsapp", status: "connected" }]).whatsapp.status).toBe("simulado");
    expect(view(env, [{ provider: "whatsapp", status: "disabled" }]).whatsapp.status).toBe("nao_conectado");
    expect(view(env, [], "anthropic").anthropic.status).toBe("falha");
  });

  it("teste de conexão é um GET de leitura e não repete o corpo nem a chave", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const reply = (status: number, body: object) => (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    expect((await probe("anthropic", { ANTHROPIC_API_KEY: "sk-segredo" }, reply(200, {}))).ok).toBe(true);
    expect(calls[0][1]?.method).toBeUndefined();
    expect(calls[0][1]?.body).toBeUndefined();
    const bad = await probe("openai", { OPENAI_API_KEY: "sk-segredo" }, reply(401, { error: { message: "sk-se...edo" } }));
    expect(bad).toEqual({ ok: false, message: "O provedor recusou o teste (HTTP 401)." });
    expect((await probe("resend", { RESEND_API_KEY: "re" }, reply(401, { name: "restricted_api_key" }))).ok).toBe(true);
    expect((await probe("toString", {}, reply(200, {}))).ok).toBe(false);
    expect((await probe("runway", {}, reply(200, {}))).message).toBe("Variável ausente: RUNWAYML_API_SECRET");
  });
});

describe("último teste de provedor", () => {
  it("grava só data, resultado e a mensagem, sem tocar no resto", () => {
    const at = new Date("2026-12-28T12:00:00Z");
    const saved = withTest({ webchat: { enabled: true } }, "resend", { ok: false, message: "O provedor recusou o teste (HTTP 401)." }, at);
    expect(saved.webchat).toEqual({ enabled: true });
    expect(lastTests(saved)).toEqual({ resend: { at: at.toISOString(), ok: false, message: "O provedor recusou o teste (HTTP 401)." } });
    expect(lastTests(withTest(saved, "constructor", { ok: true, message: "x" }, at))).toEqual(lastTests(saved));
    expect(lastTests(null)).toEqual({});
  });
});
