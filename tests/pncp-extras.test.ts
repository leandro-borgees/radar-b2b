import { describe, expect, it } from "vitest";
import { extraStart, scanExtras, toContract, toPlan } from "@/modules/tenders/extras";
import { saveTenders } from "@/modules/tenders/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const contract = (uf: string, over = {}) => ({
  numeroControlePNCP: "11111111000111-2-000182/2026", objetoContrato: "Fornecimento de canecas", receita: false,
  orgaoEntidade: { cnpj: "11111111000111", razaoSocial: "Órgão A" }, unidadeOrgao: { ufSigla: uf, municipioNome: "Santos" },
  tipoPessoa: "PF", nomeRazaoSocialFornecedor: "Fulano", valorGlobal: 10.5, ...over,
});
const ata = (cnpj: string) => ({
  numeroControlePNCPAta: `${cnpj}-1-000001/2026-000002`, numeroControlePNCPCompra: `${cnpj}-1-000001/2026`,
  objetoContratacao: "Registro de preços de brindes", nomeOrgao: "Órgão B", vigenciaFim: "2027-05-01",
});
const plan = {
  idPcaPncp: "33333333000133-0-000001/2027", anoPca: 2027, orgaoEntidadeCnpj: "33333333000133", orgaoEntidadeRazaoSocial: "Órgão C",
  itens: [{ numeroItem: 1, descricaoItem: "Mochila" }, { numeroItem: 2, descricaoItem: "Curso de capacitação" }],
};

describe("contratos, atas e PCA", () => {
  it("filtra contrato por UF e termo, sem nome de pessoa física", () => {
    expect(toContract(contract("SC"), "SP", ["caneca"])).toBeNull();
    expect(toContract(contract("SP", { receita: true }), "SP", ["caneca"])).toBeNull();
    const c = toContract(contract("SP"), "SP", ["caneca"])!;
    expect(c).toMatchObject({ kind: "contrato", estimated_cents: 1050, url: "https://pncp.gov.br/app/contratos/11111111000111/2026/182" });
    expect(c.object).not.toContain("Fulano");
  });
  it("leva do PCA só os itens com os termos", () => {
    expect(toPlan(plan, 2026, ["mochila"])!.items).toHaveLength(1);
    expect(toPlan(plan, 2028, ["mochila"])).toBeNull();
  });
  it("só aceita ata quando a compra de origem confirma a UF, e percorre as três fontes", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      const json = (body: unknown) => new Response(JSON.stringify(body));
      const page = (data: unknown[]) => json({ data, totalPaginas: 1 });
      if (url.includes("/contratos/")) return page([contract("SP")]);
      if (url.includes("/atas/")) return page([ata("22222222000122"), ata("44444444000144")]);
      if (url.includes("/pca/")) return page([plan]);
      const cnpj = /orgaos\/(\w{14})/.exec(url)![1];
      return json({
        numeroControlePNCP: `${cnpj}-1-000001/2026`, anoCompra: 2026, sequencialCompra: 1, objetoCompra: "x",
        orgaoEntidade: { cnpj, razaoSocial: "B" }, unidadeOrgao: { ufSigla: cnpj.startsWith("2") ? "SP" : "RJ" },
      });
    }) as unknown as typeof fetch;
    const o = { today: "2026-12-25", terms: ["caneca", "brinde", "mochila"], agencies: ["33333333000133"], pauseMs: 0, fetcher };
    const first = await scanExtras(extraStart({ from: "2026-12-24", to: "2026-12-24" }), o);
    expect(first.found.map((p) => p.kind)).toEqual(["contrato", "ata"]);
    expect(first.next).toMatchObject({ source: 2 });
    const second = await scanExtras(first.next!, o);
    expect(second.found.map((p) => p.kind)).toEqual(["pca"]);
    expect(second.next).toBeNull();
    expect(calls.at(-1)).toContain("cnpj=33333333000133");

    const pg = await freshDb();
    const db = pgClient(pg);
    const { ws } = await seedWorkspace(pg, "ext");
    const all = [...first.found, ...second.found];
    expect(await saveTenders(db, ws, all)).toEqual({ created: 3, changed: 0 });
    expect(await saveTenders(db, ws, all)).toEqual({ created: 0, changed: 0 });
    // Outra página do mesmo plano acrescenta itens; cancelada nunca registrada não entra.
    const more = { ...second.found[0], items: [{ ...second.found[0].items![0], number: 3, description: "Mochila grande" }] };
    const cancelled = { ...first.found[1], external_id: "nova", onlyUpdate: true };
    expect(await saveTenders(db, ws, [more, cancelled])).toEqual({ created: 0, changed: 1 });
    const row = await db.from("public_tenders").select("items").eq("workspace_id", ws).eq("kind", "pca").single();
    expect(row.data!.items).toHaveLength(2);
    await pg.close();
  }, 60_000);
});
