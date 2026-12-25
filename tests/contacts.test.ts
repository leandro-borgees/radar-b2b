import { describe, expect, it } from "vitest";
import { emails, officialSite, phones } from "@/modules/contacts/extract";
import { lookup } from "@/modules/contacts/find";

describe("contatos do site", () => {
  it("aceita e-mail do domínio, prioriza compras/marketing e ignora privacidade", () => {
    const html = 'privacidade@acme.com.br contato@acme.com.br marketing&#64;acme.com.br outro@agencia.com <a href="mailto:acme@gmail.com">x</a> logo@2x.png';
    expect(emails(html, "acme.com.br")).toEqual(["marketing@acme.com.br", "contato@acme.com.br", "acme@gmail.com"]);
  });
  it("lê tel, WhatsApp e número com DDD, sem confundir com CNPJ", () => {
    const html = '<a href="tel:+55 (19) 3232-1000">a</a> wa.me/5511998887766 (65) 99999-0000 CNPJ 12.345.678/0001-90';
    expect(phones(html)).toEqual(["5511998887766", "551932321000", "5565999990000"]);
  });
  it("descarta e-mail de dados ou imprensa e número de exemplo", () => {
    expect(emails("protecao.dados@a.com.br imprensa@a.com.br", "a.com.br")).toEqual([]);
    expect(phones("wa.me/5548900000000")).toEqual([]);
  });
  it("só assume o site quando há um único domínio externo", () => {
    const base = "https://feira.example.com/expositor/acme/";
    const one = '<a href="https://www.acme.com.br">s</a><a href="https://wa.me/5511">w</a><a href="https://instagram.com/acme">i</a>';
    expect(officialSite(one, base)).toBe("acme.com.br");
    expect(officialSite(one + '<a href="https://beta.com">b</a>', base)).toBeNull();
  });
  it("vai da página do expositor ao contato do site", async () => {
    const site: Record<string, string> = {
      "https://f.example.com/e/acme": '<a href="https://acme.com.br">site</a>',
      "https://acme.com.br/": '<a href="/contato">Contato</a>',
      "https://acme.com.br/contato": "vendas@acme.com.br (11) 3000-0000",
    };
    const get = async (url: string) => { if (!(url in site)) throw new Error("404"); return { url, text: site[url] }; };
    expect(await lookup({ domain: null, pages: ["https://f.example.com/e/acme"] }, get))
      .toMatchObject({ domain: "acme.com.br", email: "vendas@acme.com.br", phone: "551130000000" });
  });
});
