/**
 * Leitura do PNCP (somente GET). Endpoints conforme as especificações oficiais:
 * https://pncp.gov.br/api/consulta/v3/api-docs (contratacoes/proposta e detalhe da compra)
 * https://pncp.gov.br/api/pncp/v3/api-docs (itens e arquivos da compra)
 */
import { z } from "zod";
import { MODALITIES, type Cursor } from "@/modules/signals/pncp";
import { matchTerm, type Doc, type Item } from "./rules";

const CONSULTA = "https://pncp.gov.br/api/consulta/v1";
const PNCP = "https://pncp.gov.br/api/pncp/v1";
const HORIZON_DAYS = 120;

const recordSchema = z.object({
  numeroControlePNCP: z.string().min(1),
  anoCompra: z.number(), sequencialCompra: z.number(),
  orgaoEntidade: z.object({ cnpj: z.string().regex(/^\w{14}$/), razaoSocial: z.string() }),
  unidadeOrgao: z.object({ municipioNome: z.string().nullish(), ufSigla: z.string().nullish() }).nullish(),
  objetoCompra: z.string(),
  tipoInstrumentoConvocatorioCodigo: z.number().nullish(),
  dataPublicacaoPncp: z.string().nullish(),
  dataEncerramentoProposta: z.string().nullish(),
  valorTotalEstimado: z.number().nullish(),
  situacaoCompraId: z.number().nullish(),
  situacaoCompraNome: z.string().nullish(),
});

export type Published = {
  external_id: string; kind: "edital" | "aviso" | "pca" | "ata" | "contrato"; agency: string; object: string; state: string | null; city: string | null;
  published_on: string | null; closes_at: string | null; estimated_cents: number | null; url: string;
  /** null quando está divulgada normalmente. */
  situation: string | null;
  /** Só o PCA traz itens já na varredura. */
  items?: Item[];
  /** Atualiza registro existente, sem criar um novo. */
  onlyUpdate?: boolean;
};

/** As datas do PNCP vêm sem fuso, no horário de Brasília. */
const brasilia = (s: string | null | undefined) =>
  s && !Number.isNaN(Date.parse(`${s}-03:00`)) ? new Date(`${s}-03:00`).toISOString() : null;
const cents = (v: number | null | undefined) => (v && v > 0 ? Math.round(v * 100) : null);

export function toPublished(raw: unknown): Published | null {
  const parsed = recordSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    external_id: r.numeroControlePNCP,
    kind: r.tipoInstrumentoConvocatorioCodigo === 2 ? "aviso" : "edital",
    agency: r.orgaoEntidade.razaoSocial.trim().slice(0, 300),
    object: r.objetoCompra.replace(/\s+/g, " ").trim().slice(0, 4000),
    state: r.unidadeOrgao?.ufSigla ?? null, city: r.unidadeOrgao?.municipioNome ?? null,
    published_on: r.dataPublicacaoPncp?.slice(0, 10) ?? null,
    closes_at: brasilia(r.dataEncerramentoProposta),
    estimated_cents: cents(r.valorTotalEstimado),
    url: `https://pncp.gov.br/app/editais/${r.orgaoEntidade.cnpj}/${r.anoCompra}/${r.sequencialCompra}`,
    situation: r.situacaoCompraId != null && r.situacaoCompraId !== 1 ? r.situacaoCompraNome ?? `código ${r.situacaoCompraId}` : null,
  };
}

export type Ref = { cnpj: string; year: string; seq: string };
export function refFromUrl(url: string): Ref | null {
  const m = /^https:\/\/pncp\.gov\.br\/app\/editais\/(\w{14})\/(\d{4})\/(\d+)$/.exec(url);
  return m ? { cnpj: m[1], year: m[2], seq: m[3] } : null;
}

export async function getJson(url: string, fetcher: typeof fetch, timeoutMs = 20_000): Promise<{ limited: true } | { limited: false; body: unknown }> {
  const res = await fetcher(url, { headers: { accept: "application/json", "user-agent": "radar-b2b/0.1" }, signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 429) return { limited: true };
  if (res.status === 204) return { limited: false, body: null };
  if (!res.ok) throw new Error(`PNCP respondeu ${res.status}`);
  return { limited: false, body: await res.json() };
}

export type Scan = { found: Published[]; next: Cursor | null; limited: boolean; pages: number };
export const START: Cursor = { modality: 0, page: 1 };

/** Compras com propostas abertas na UF cujo objeto contém um dos termos. */
export async function scanTenders(cursor: Cursor, o: {
  today: string; terms: string[]; uf?: string; maxPages?: number; budgetMs?: number; pauseMs?: number; fetcher?: typeof fetch;
}): Promise<Scan> {
  const { today, terms, uf = "SP", maxPages = 5, budgetMs = 25_000, pauseMs = 1500, fetcher = fetch } = o;
  const end = new Date(Date.parse(`${today}T00:00:00Z`) + HORIZON_DAYS * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
  const started = Date.now();
  const out: Scan = { found: [], next: cursor, limited: false, pages: 0 };
  while (out.next && out.pages < maxPages && Date.now() - started < budgetMs) {
    const { modality, page }: Cursor = out.next;
    if (out.pages) await new Promise((r) => setTimeout(r, pauseMs));
    const query = new URLSearchParams({
      dataFinal: end, uf, codigoModalidadeContratacao: String(MODALITIES[modality]), pagina: String(page), tamanhoPagina: "50",
    });
    const res = await getJson(`${CONSULTA}/contratacoes/proposta?${query}`, fetcher);
    if (res.limited) { out.limited = true; break; }
    const body = z.object({ data: z.array(z.unknown()), totalPaginas: z.number() }).parse(res.body ?? { data: [], totalPaginas: 0 });
    for (const raw of body.data) {
      const p = toPublished(raw);
      if (p && !p.situation && p.state === uf && (!p.closes_at || p.closes_at.slice(0, 10) >= today) && matchTerm(p.object, terms)) out.found.push(p);
    }
    out.pages++;
    out.next = page < body.totalPaginas ? { modality, page: page + 1 } : modality + 1 < MODALITIES.length ? { modality: modality + 1, page: 1 } : null;
  }
  return out;
}

const itemSchema = z.object({
  numeroItem: z.number().nullish(), descricao: z.string(), quantidade: z.number().nullish(), unidadeMedida: z.string().nullish(),
  valorUnitarioEstimado: z.number().nullish(), valorTotal: z.number().nullish(), orcamentoSigiloso: z.boolean().nullish(),
});
const docSchema = z.object({
  url: z.string().startsWith("https://pncp.gov.br/"), titulo: z.string().nullish(), tipoDocumentoNome: z.string().nullish(), statusAtivo: z.boolean().nullish(),
});

export const toItem = (raw: unknown): Item | null => {
  const r = itemSchema.safeParse(raw).data;
  return r ? {
    number: r.numeroItem ?? null, description: r.descricao.replace(/\s+/g, " ").trim().slice(0, 1000),
    quantity: r.quantidade ?? null, unit: r.unidadeMedida ?? null,
    unit_cents: r.orcamentoSigiloso ? null : cents(r.valorUnitarioEstimado), total_cents: r.orcamentoSigiloso ? null : cents(r.valorTotal),
    confidential: Boolean(r.orcamentoSigiloso),
  } : null;
};
export const toDoc = (raw: unknown): Doc | null => {
  const r = docSchema.safeParse(raw).data;
  return r && r.statusAtivo !== false
    ? { type: "document", title: (r.titulo ?? r.tipoDocumentoNome ?? "Documento").slice(0, 200), url: r.url, kind: r.tipoDocumentoNome ?? null }
    : null;
};

export type Detail = { published: Published | null; items: Item[]; documents: Doc[] };
/** Dados atuais de uma compra, com até 200 itens e 50 documentos. */
export async function fetchDetail(ref: Ref, fetcher: typeof fetch = fetch): Promise<Detail> {
  const path = `orgaos/${ref.cnpj}/compras/${ref.year}/${ref.seq}`;
  const read = async (url: string) => {
    const r = await getJson(url, fetcher);
    if (r.limited) throw new Error("O PNCP limitou as consultas. Tente novamente em alguns minutos.");
    return r.body;
  };
  const head = await read(`${CONSULTA}/${path}`);
  const items = await read(`${PNCP}/${path}/itens?pagina=1&tamanhoPagina=200`);
  const docs = await read(`${PNCP}/${path}/arquivos?pagina=1&tamanhoPagina=50`);
  const list = <T>(v: unknown, map: (raw: unknown) => T | null) => (Array.isArray(v) ? v.map(map).filter((x): x is T => x !== null) : []);
  return { published: toPublished(head), items: list(items, toItem), documents: list(docs, toDoc) };
}
