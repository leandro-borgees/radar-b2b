import { describe, expect, it } from "vitest";
import { formRefusal } from "@/modules/site/public-request";
import { checkAgainstPublished, parseCustomFields, quoteSchema, validDocument } from "@/modules/site/form";
import { frameAncestors, normalizeHost, rewritePath, sameOrigin, txtMatches } from "@/modules/site/hosts";
import { parseOrigin } from "@/modules/site/origin";

describe("origem", () => {
  it("guarda só chaves conhecidas e infere o canal", () => {
    expect(parseOrigin({ gclid: "abc", channel: "manual", x: "1" })).toEqual({ channel: "google_ads", gclid: "abc" });
    expect(parseOrigin({ utm_source: "instagram", utm_medium: "paid" }).channel).toBe("instagram_ads");
    expect(parseOrigin({ fbclid: "f" })).toEqual({ channel: "site", fbclid: "f" });
    expect(parseOrigin(null)).toEqual({ channel: "site" });
  });
  it("aceita POST apenas do mesmo host", () => {
    const h = (origin: string | null) => new Headers({ host: "loja.com.br", ...(origin ? { origin } : {}) });
    expect(sameOrigin(h("https://loja.com.br"))).toBe(true);
    for (const bad of ["https://outro.com", "null", null]) expect(sameOrigin(h(bad))).toBe(false);
  });
});

describe("domínio e incorporação", () => {
  it("normaliza e recusa hosts inválidos", () => {
    expect(normalizeHost("https://Loja.Exemplo.com.br/x")).toBe("loja.exemplo.com.br");
    for (const bad of ["localhost", "10.0.0.1", "a b.com", "x.com;script-src *"]) expect(normalizeHost(bad)).toBeNull();
  });
  it("permite iframe só nos domínios liberados", () => {
    expect(frameAncestors([])).toBe("frame-ancestors 'self'");
    expect(frameAncestors(["cliente.com", "mal; default-src *"])).toBe("frame-ancestors 'self' https://cliente.com");
  });
  it("confere o TXT e reescreve o domínio próprio", () => {
    expect(txtMatches([["radar-verify=", "tok"]], "tok")).toBe(true);
    expect(txtMatches([["radar-verify=outro"]], "tok")).toBe(false);
    expect(rewritePath("geo", "/")).toBe("/s/geo");
    expect(rewritePath("geo", "/s/outra")).toBe("/s/geo/s/outra");
    expect(rewritePath("geo", "/api/public/quote")).toBeNull();
  });
});

describe("formulário público", () => {
  const base = { slug: "geo", idempotency_key: "3f1b2c4a-1111-4222-8333-123456789012", name: "Ana", phone: "(11) 99999-8888" };
  it("aceita quantidade e prazo indefinidos", () => {
    expect(quoteSchema.parse(base)).toMatchObject({ phone: "5511999998888", quantity: "", needed_by: "" });
    expect(quoteSchema.safeParse({ ...base, quantity: "0" }).success).toBe(false);
    expect(quoteSchema.safeParse({ ...base, document: "111.111.111-11" }).success).toBe(false);
    expect(validDocument("52998224725")).toBe(true);
    expect(validDocument("11222333000181")).toBe(true);
  });
  it("valida contra o que está publicado", () => {
    const product = { variants: [{ name: "Azul" }], custom_fields: parseCustomFields("Cor da tampa | lista | obrigatorio | Preta; Branca") };
    expect(checkAgainstPublished(product, "Azul", { "cor-da-tampa": "Preta" })).toEqual(["Variação: Azul", "Cor da tampa: Preta"]);
    expect(checkAgainstPublished(product, "Verde", {})).toHaveProperty("error");
    expect(checkAgainstPublished(product, "", {})).toHaveProperty("error");
  });
});

describe("recusa em formulário HTML", () => {
  const token = "a".repeat(32);
  const refusal = (referer?: string) => formRefusal(
    new Request("https://x.com/api/public/proposal", { headers: referer ? { referer } : {} }), "p",
    Response.json({ error: "Muitas tentativas." }, { status: 429 }));
  it("volta para a página do link e nunca para fora", async () => {
    expect((await refusal(`https://x.com/p/${token}`)).headers.get("location")).toBe(`/p/${token}?erro=Muitas%20tentativas.`);
    expect((await refusal("https://mal.com/outra")).status).toBe(429);
    expect((await refusal()).status).toBe(429);
  });
});
