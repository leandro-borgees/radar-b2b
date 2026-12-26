/**
 * Atas, contratos e PCA do PNCP (somente GET). https://pncp.gov.br/api/consulta/v3/api-docs
 * - /contratos/atualizacao não filtra UF na consulta, mas cada registro traz a UF da unidade.
 * - /atas/atualizacao não traz UF: a ata só entra depois de a compra de origem confirmar a UF.
 * - /pca/atualizacao não traz UF: consulta apenas o CNPJ de órgãos que a operação já acompanha.
 */
import { z } from "zod";
import { getJson, toPublished, type Published } from "./pncp";
import { matchTerm, type Item } from "./rules";

const CONSULTA = "https://pncp.gov.br/api/consulta/v1";
const PAGE = 500;

export type Window = { from: string; to: string };
/** source: 0 contratos, 1 atas, 2 PCA (um órgão por vez). */
export type ExtraCursor = Window & { source: number; page: number; agency: number };
export const extraStart = (w: Window): ExtraCursor => ({ ...w, source: 0, page: 1, agency: 0 });

const compact = (day: string) => day.replaceAll("-", "");
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const br = (day: string) => day.slice(0, 10).split("-").reverse().join("/");
const cents = (v: number | null | undefined) => (v && v > 0 ? Math.round(v * 100) : null);
const CONTROL = /^(\w{14})-\d-(\d+)\/(\d{4})(?:-(\d+))?$/;

const contractSchema = z.object({
  numeroControlePNCP: z.string().regex(CONTROL), objetoContrato: z.string(),
  orgaoEntidade: z.object({ cnpj: z.string(), razaoSocial: z.string() }),
  unidadeOrgao: z.object({ municipioNome: z.string().nullish(), ufSigla: z.string() }),
  receita: z.boolean().nullish(), tipoPessoa: z.string().nullish(), nomeRazaoSocialFornecedor: z.string().nullish(),
  valorGlobal: z.number().nullish(), dataVigenciaFim: z.string().nullish(), dataPublicacaoPncp: z.string().nullish(),
});

export function toContract(raw: unknown, uf: string, terms: string[]): Published | null {
  const r = contractSchema.safeParse(raw).data;
  // Contrato de receita é o órgão vendendo: não interessa.
  if (!r || r.receita || r.unidadeOrgao.ufSigla !== uf || !matchTerm(r.objetoContrato, terms)) return null;
  const [, cnpj, seq, year] = CONTROL.exec(r.numeroControlePNCP)!;
  // Nome de pessoa física não é copiado.
  const supplier = r.tipoPessoa === "PJ" && r.nomeRazaoSocialFornecedor ? ` · Fornecedor: ${clean(r.nomeRazaoSocialFornecedor)}` : "";
  const until = r.dataVigenciaFim ? ` · Vigência até ${br(r.dataVigenciaFim)}` : "";
  return {
    external_id: r.numeroControlePNCP, kind: "contrato", agency: clean(r.orgaoEntidade.razaoSocial).slice(0, 300),
    object: `${clean(r.objetoContrato).slice(0, 3500)}${supplier.slice(0, 300)}${until}`,
    state: uf, city: r.unidadeOrgao.municipioNome ?? null, published_on: r.dataPublicacaoPncp?.slice(0, 10) ?? null,
    closes_at: null, estimated_cents: cents(r.valorGlobal),
    url: `https://pncp.gov.br/app/contratos/${cnpj}/${year}/${Number(seq)}`, situation: null,
  };
}

const ataSchema = z.object({
  numeroControlePNCPAta: z.string().regex(CONTROL), numeroControlePNCPCompra: z.string().regex(CONTROL),
  objetoContratacao: z.string(), nomeOrgao: z.string(), cancelado: z.boolean().nullish(),
  vigenciaFim: z.string().nullish(), dataPublicacaoPncp: z.string().nullish(),
});
type Ata = z.infer<typeof ataSchema>;

function toAta(r: Ata, place: { state: string; city: string | null }, today: string): Published {
  const [, cnpj, seq, year, ata] = CONTROL.exec(r.numeroControlePNCPAta)!;
  const until = r.vigenciaFim ? ` · Vigência até ${br(r.vigenciaFim)}` : "";
  return {
    external_id: r.numeroControlePNCPAta, kind: "ata", agency: clean(r.nomeOrgao).slice(0, 300),
    object: `${r.cancelado ? "CANCELADA · " : ""}${clean(r.objetoContratacao).slice(0, 3900)}${until}`,
    ...place, published_on: r.dataPublicacaoPncp?.slice(0, 10) ?? null, closes_at: null, estimated_cents: null,
    url: `https://pncp.gov.br/app/atas/${cnpj}/${year}/${Number(seq)}/${Number(ata ?? 1)}`, situation: null,
    // Cancelada ou vencida só atualiza o que já estava registrado.
    onlyUpdate: Boolean(r.cancelado) || Boolean(r.vigenciaFim && r.vigenciaFim.slice(0, 10) < today),
  };
}

const planSchema = z.object({
  idPcaPncp: z.string().regex(CONTROL), anoPca: z.number(), orgaoEntidadeCnpj: z.string(), orgaoEntidadeRazaoSocial: z.string(),
  nomeUnidade: z.string().nullish(), dataPublicacaoPNCP: z.string().nullish(),
  itens: z.array(z.object({
    numeroItem: z.number().nullish(), descricaoItem: z.string().nullish(), pdmDescricao: z.string().nullish(),
    quantidadeEstimada: z.number().nullish(), unidadeFornecimento: z.string().nullish(),
    valorUnitario: z.number().nullish(), valorTotal: z.number().nullish(),
  })),
});

export function toPlan(raw: unknown, year: number, terms: string[]): Published | null {
  const r = planSchema.safeParse(raw).data;
  if (!r || r.anoPca < year) return null;
  const items: Item[] = r.itens.filter((i) => matchTerm(`${i.descricaoItem ?? ""} ${i.pdmDescricao ?? ""}`, terms)).map((i) => ({
    number: i.numeroItem ?? null, description: clean(i.descricaoItem || i.pdmDescricao || "").slice(0, 1000),
    quantity: i.quantidadeEstimada ?? null, unit: i.unidadeFornecimento ?? null,
    unit_cents: cents(i.valorUnitario), total_cents: cents(i.valorTotal), confidential: false,
  }));
  if (!items.length) return null;
  return {
    external_id: r.idPcaPncp, kind: "pca", agency: clean(r.orgaoEntidadeRazaoSocial).slice(0, 300),
    object: `Plano de contratações ${r.anoPca}, itens com os termos procurados${r.nomeUnidade ? ` · ${clean(r.nomeUnidade)}` : ""}`,
    // O PCA não informa UF nem município.
    state: null, city: null, published_on: r.dataPublicacaoPNCP?.slice(0, 10) ?? null, closes_at: null, estimated_cents: null,
    url: `https://pncp.gov.br/app/pca/${r.orgaoEntidadeCnpj}/${r.anoPca}`, situation: null, items,
  };
}

const pageSchema = z.object({ data: z.array(z.unknown()), totalPaginas: z.number() });
export type ExtraScan = { found: Published[]; next: ExtraCursor | null; limited: boolean; pages: number; skipped: number };

export async function scanExtras(cursor: ExtraCursor, o: {
  today: string; terms: string[]; agencies: string[]; uf?: string; maxPages?: number; budgetMs?: number; pauseMs?: number; fetcher?: typeof fetch;
}): Promise<ExtraScan> {
  const { today, terms, agencies, uf = "SP", maxPages = 3, budgetMs = 30_000, pauseMs = 1000, fetcher = fetch } = o;
  const started = Date.now();
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const out: ExtraScan = { found: [], next: cursor, limited: false, pages: 0, skipped: 0 };
  const places = new Map<string, { state: string; city: string | null } | null>();
  const page = async (path: string, params: Record<string, string>) => {
    const res = await getJson(`${CONSULTA}/${path}?${new URLSearchParams({ ...params, tamanhoPagina: String(PAGE) })}`, fetcher, 40_000);
    return res.limited ? null : pageSchema.parse(res.body ?? { data: [], totalPaginas: 0 });
  };

  while (out.next && out.pages < maxPages && Date.now() - started < budgetMs) {
    const c: ExtraCursor = out.next;
    // O PCA usa outra janela de datas: para aqui e quem chamou ajusta.
    if (c.source === 2 && cursor.source !== 2) break;
    if (c.source === 2 && !agencies[c.agency]) { out.next = null; break; }
    if (out.pages) await wait(pauseMs);
    const range = { dataInicial: compact(c.from), dataFinal: compact(c.to), pagina: String(c.page) };
    let body: z.infer<typeof pageSchema> | null;
    if (c.source === 0) {
      body = await page("contratos/atualizacao", range);
      for (const raw of body?.data ?? []) {
        const p = toContract(raw, uf, terms);
        if (p) out.found.push(p);
      }
    } else if (c.source === 1) {
      body = await page("atas/atualizacao", range);
      for (const raw of body?.data ?? []) {
        const r = ataSchema.safeParse(raw).data;
        if (!r || !matchTerm(r.objetoContratacao, terms)) continue;
        if (!places.has(r.numeroControlePNCPCompra)) {
          const [, cnpj, seq, year] = CONTROL.exec(r.numeroControlePNCPCompra)!;
          await wait(pauseMs / 4);
          try {
            const res = await getJson(`${CONSULTA}/orgaos/${cnpj}/compras/${year}/${Number(seq)}`, fetcher);
            // Sem avançar a página: a próxima execução refaz esta.
            if (res.limited) { body = null; break; }
            const buy = toPublished(res.body);
            places.set(r.numeroControlePNCPCompra, buy?.state ? { state: buy.state, city: buy.city } : null);
          } catch {
            out.skipped++;
            continue;
          }
        }
        const place = places.get(r.numeroControlePNCPCompra);
        if (place?.state === uf) out.found.push(toAta(r, place, today));
      }
    } else {
      try {
        body = await page("pca/atualizacao", { dataInicio: compact(c.from), dataFim: compact(c.to), cnpj: agencies[c.agency], pagina: String(c.page) });
      } catch {
        // A fonte costuma falhar em alguns órgãos: segue para o próximo.
        out.skipped++;
        body = { data: [], totalPaginas: 0 };
      }
      for (const raw of body?.data ?? []) {
        const p = toPlan(raw, Number(today.slice(0, 4)), terms);
        if (p) out.found.push(p);
      }
    }
    if (!body) { out.limited = true; break; }
    out.pages++;
    if (c.page < body.totalPaginas) out.next = { ...c, page: c.page + 1 };
    else if (c.source < 2) out.next = { ...c, source: c.source + 1, page: 1 };
    else out.next = agencies[c.agency + 1] ? { ...c, agency: c.agency + 1, page: 1 } : null;
  }
  return out;
}
