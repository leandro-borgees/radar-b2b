import { describe, expect, it } from "vitest";
import { adequacy, approachBy } from "@/modules/radar/deadline";
import { parseCsv, rowsToExhibitors } from "@/modules/radar/csv";
import { fetchAllowed } from "@/modules/radar/collect";
import { eventKeys, matchCompany, type Candidate } from "@/modules/radar/match";
import { BlockedError, checkUrl, guardedLookup, isBlockedIp, safeFetch, type Transport } from "@/modules/radar/net";
import { parseIcal, parseJson, parseList, parseRss, parseSource } from "@/modules/radar/parsers";
import { parseRobots } from "@/modules/radar/robots";

describe("SSRF", () => {
  it("bloqueia endereços privados e especiais", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
      "255.255.255.255", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:7f00:1::"])
      expect(isBlockedIp(ip), ip).toBe(true);
    expect(isBlockedIp("8.8.8.8")).toBe(false);
    expect(isBlockedIp("2606:4700:4700::1111")).toBe(false);
  });
  it("valida esquema, porta, credenciais e IP escrito de outras formas", () => {
    for (const url of ["file:///etc/passwd", "ftp://x.com", "http://localhost/", "http://0x7f000001/", "http://2130706433/",
      "http://[::ffff:127.0.0.1]/", "http://user:pw@example.com/", "http://example.com:8080/", "http://intranet.local/"])
      expect(() => checkUrl(url), url).toThrow();
    expect(checkUrl("https://example.com/a").hostname).toBe("example.com");
  });
  it("revalida o destino do redirect", async () => {
    const transport: Transport = async () => ({ status: 302, headers: { location: "http://169.254.169.254/x" }, body: Buffer.alloc(0) });
    await expect(safeFetch("https://example.com", { transport })).rejects.toThrow(/privado|local/);
  });
  it("recusa DNS que resolve para IP privado, mesmo misturado com público", async () => {
    const lookup = guardedLookup((_h, cb) => cb(null, [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }]));
    const error = await new Promise((r) => lookup("evil.example", {}, (e) => r(e)));
    expect(String(error)).toMatch(/privado/);
  });
});

describe("robots e bloqueios", () => {
  const site = (robots: string, status = 200): Transport => async (url) => url.pathname === "/robots.txt"
    ? { status: 200, headers: {}, body: Buffer.from(robots) }
    : { status, headers: {}, body: Buffer.from("ok") };
  it("aplica a regra mais longa e curingas", () => {
    const r = parseRobots("User-agent: *\nDisallow: /privado\nAllow: /privado/publico\nDisallow: /*.pdf$\nCrawl-delay: 5");
    expect(r.allows("/privado/x")).toBe(false);
    expect(r.allows("/privado/publico/1")).toBe(true);
    expect(r.allows("/a.pdf")).toBe(false);
    expect(r.allows("/a.pdf?x")).toBe(true);
    expect(r.delay).toBe(5);
    expect(parseRobots("User-agent: *\nDisallow: /\nUser-agent: RadarB2B\nDisallow: /x").allows("/y")).toBe(true);
  });
  it("não coleta o que o robots proíbe e separa bloqueio definitivo de falha passageira", async () => {
    await expect(fetchAllowed("https://example.com/lista", site("User-agent: *\nDisallow: /lista"))).rejects.toThrow(/robots/);
    await expect(fetchAllowed("https://example.com/lista", site("", 403))).rejects.toBeInstanceOf(BlockedError);
    for (const status of [429, 503])
      await expect(fetchAllowed("https://example.com/lista", site("", status))).rejects.not.toBeInstanceOf(BlockedError);
    await expect(fetchAllowed("https://example.com/lista", site(""))).resolves.toMatchObject({ text: "ok" });
  });
});

describe("conectores", () => {
  it("lê RSS/Atom sem tratar publicação como data do evento", () => {
    const [a] = parseRss(`<rss><item><title><![CDATA[Feira X 2027]]></title><link>https://x.com/f</link><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate></item></rss>`);
    expect(a).toEqual({ name: "Feira X 2027", url: "https://x.com/f", publishedAt: "2026-12-01" });
    expect(parseRss(`<feed><entry><title>A &amp; B</title><link href="javascript:alert(1)"/></entry></feed>`)[0]).toMatchObject({ name: "A & B", url: null });
  });
  it("lê iCal com linhas dobradas e fim exclusivo", () => {
    const ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Feira de\r\n  Brindes\r\nDTSTART;VALUE=DATE:20270310\r\nDTEND;VALUE=DATE:20270313\r\nLOCATION:São Paulo\\, SP\r\nORGANIZER;CN=Org:mailto:a@b.com\r\nEND:VEVENT\r\nEND:VCALENDAR";
    expect(parseIcal(ics)[0]).toMatchObject({ name: "Feira de Brindes", startsOn: "2027-03-10", endsOn: "2027-03-12", city: "São Paulo, SP", organizer: "Org" });
  });
  it("lê JSON com mapeamento e descarta data impossível", () => {
    const out = parseJson(`{"data":{"itens":[{"t":"Expo","d":"31/02/2027"}]}}`, { itemsPath: "data.itens", fields: { name: "t", startsOn: "d" } });
    expect(out.events[0]).toMatchObject({ name: "Expo", startsOn: null });
    expect(parseSource("api", `[{"company":"Acme"}]`, { records: "exhibitors" }, "https://x.com").exhibitors[0].company).toBe("Acme");
  });
  it("lê lista HTML por seletores", () => {
    const html = `<script>var x='<div class="card">'</script><ul><li class="card big"><h3>A&ccedil;o Ltda</h3><span class=estande>B12</span><a href="/e/aco">ver</a></li></ul>`;
    expect(parseList(html, { selectors: { item: "ul li.card", name: "h3", booth: ".estande", link: "a" } }, "https://x.com/lista"))
      .toEqual([{ company: "Aço Ltda", booth: "B12", evidenceUrl: "https://x.com/e/aco", domain: null }]);
  });
  it("não perde itens depois de um link sem a aspa final", () => {
    const html = `<ul><li><b>A</b><a href="https://a.com>a.com</a></li><li class="x"><b>B</b></li><li><b>C</b><a href="https://c.com">c</a></li></ul>`;
    expect(parseList(html, { selectors: { item: "li", name: "b" } }, "https://x.com").map((e) => e.company)).toEqual(["A", "B", "C"]);
  });
  it("importa CSV com ; aspas e BOM", () => {
    const rows = parseCsv('﻿Empresa;Estande;Link\r\n"Acme; Filial ""A""";A1;javascript:x\n;B2;\n');
    const out = rowsToExhibitors(rows);
    expect(out.items).toEqual([{ company: 'Acme; Filial "A"', document: null, domain: null, booth: "A1", role: null, evidenceUrl: null }]);
    expect(out.errors).toHaveLength(2);
  });
});

describe("dedupe", () => {
  const base: Candidate[] = [
    { id: "1", name: "Acme Ltda", document: "11222333000144", domain: "acme.com.br", aliases: ["Acme Brasil"] },
    { id: "2", name: "Padaria Sol", document: null, domain: null, aliases: [] },
  ];
  const match = (company: string, extra = {}) => matchCompany({ company, ...extra }, base);
  it("casa por documento, domínio, nome e alias", () => {
    expect(match("Outro", { document: "11.222.333/0001-44" })).toEqual({ kind: "match", id: "1" });
    expect(match("Outro", { domain: "https://www.acme.com.br/x" })).toEqual({ kind: "match", id: "1" });
    expect(match("ACME BRASIL")).toEqual({ kind: "match", id: "1" });
    expect(match("padaria sol")).toEqual({ kind: "match", id: "2" });
  });
  it("manda o ambíguo para revisão", () => {
    expect(match("Acme S.A.")).toEqual({ kind: "review", candidateId: "1" });
    expect(match("Padaria Sol do Norte")).toEqual({ kind: "review", candidateId: "2" });
    expect(match("Outra Empresa")).toEqual({ kind: "new" });
  });
  it("não funde identificadores divergentes", () =>
    expect(match("Acme Ltda", { document: "99888777000166" })).toEqual({ kind: "review", candidateId: "1" }));
  it("separa edições anuais da mesma série", () => {
    const a = eventKeys({ name: "24ª Expo Revestir 2026" }), b = eventKeys({ name: "Expo Revestir", startsOn: "2027-03-01" });
    expect(a.seriesKey).toBe(b.seriesKey);
    expect([a.edition, b.edition]).toEqual(["2026", "2027"]);
  });
});

describe("prazo de abordagem", () => {
  it("usa entrega desejada ou data do evento menos os prazos", () => {
    expect(approachBy({ eventStart: "2027-03-30" })).toMatchObject({ date: "2027-03-06", basis: "evento", leadDays: 24 });
    expect(approachBy({ desiredDelivery: "2027-03-10", eventStart: "2027-03-30", rules: { quote_days: 1, art_days: 0, supply_days: 0, personalization_days: 0, shipping_days: 0, buffer_days: 0 } }))
      .toMatchObject({ date: "2027-03-09", basis: "entrega", assumed: [] });
  });
  it("trata dados faltantes", () => {
    expect(approachBy({}).date).toBeNull();
    expect(approachBy({ eventStart: "2027-01-01", rules: { quote_days: -3 } }).assumed).toContain("quote_days");
    expect(adequacy(null, "2026-12-20").tone).toBe("warn");
    expect(adequacy("2026-12-01", "2026-12-20").tone).toBe("bad");
  });
});
