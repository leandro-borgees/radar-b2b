/**
 * PNCP, API pública de consulta (https://pncp.gov.br/api/consulta/swagger-ui/index.html).
 * `/v1/contratacoes/proposta` lista as compras com propostas abertas. Não busca por palavra:
 * percorremos as de São Paulo e filtramos o objeto aqui. Não toca no banco.
 */
import { z } from "zod";
import { fold } from "@/modules/radar/match";
import { isoDate } from "@/modules/radar/text";
import type { Connector } from "./connectors";
import { candidateSchema, type Candidate } from "./signal";

const BASE = "https://pncp.gov.br/api/consulta/v1/contratacoes/proposta";
/** Pregão eletrônico, dispensa, pregão presencial e concorrência eletrônica. */
export const MODALITIES = [6, 8, 7, 4];
const PAGE_SIZE = 50; // máximo aceito pela API
/** Prazo final de propostas considerado, a partir de hoje. */
const HORIZON_DAYS = 120;

const ITEM = "camisetas?|bones?|canetas?|mochilas?|garrafas?|copos?|agendas?|cadernos?|chaveiros?|cordao|cordoes|bottons?|broches?|sacolas?|bolsas?|kits?|materia(?:l|is)(?: grafico)?s?";
const CUSTOM = "personalizad|promociona";
/** Da mais forte para a mais fraca; vale a primeira que casar. */
const RULES: [number, RegExp][] = [
  [85, /\bbrindes?\b|\bsqueezes?\b|\becobags?\b|materia(?:l|is) promociona/],
  [75, new RegExp(`\\b(?:${ITEM})\\b[^.;]{0,60}?(?:${CUSTOM})|(?:${CUSTOM})\\w*[^.;]{0,30}?\\b(?:${ITEM})\\b|\\bcanecas?\\b`)],
  [60, /materia(?:l|is) (?:grafico|de divulgacao)|servicos? (?:graficos?|de grafica)|impressos? graficos?|\bbanners?\b|\bpanfletos?\b|\bfolders?\b/],
  [50, /\bcamisetas?\b|\btrofeus?\b|\bmedalhas?\b/],
];

export function relevance(text: string): { score: number; term: string } | null {
  const t = fold(text);
  for (const [score, rule] of RULES) {
    const found = rule.exec(t);
    if (found) return { score, term: found[0] };
  }
  return null;
}

const recordSchema = z.object({
  numeroControlePNCP: z.string(),
  anoCompra: z.number(),
  sequencialCompra: z.number(),
  orgaoEntidade: z.object({ cnpj: z.string().regex(/^\w{14}$/), razaoSocial: z.string() }),
  unidadeOrgao: z.object({ municipioNome: z.string().nullish(), ufSigla: z.string(), nomeUnidade: z.string().nullish() }),
  objetoCompra: z.string(),
  modalidadeNome: z.string().nullish(),
  dataEncerramentoProposta: z.string(),
  valorTotalEstimado: z.number().nullish(),
  situacaoCompraId: z.number(),
});

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Registro da API -> candidato; null se não interessa. `today` é AAAA-MM-DD. */
export function toCandidate(raw: unknown, today: string): Candidate | null {
  const parsed = recordSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  const deadline = isoDate(r.dataEncerramentoProposta);
  // 1 = divulgada; 2 revogada, 3 anulada, 4 suspensa.
  if (r.situacaoCompraId !== 1 || r.unidadeOrgao.ufSigla !== "SP" || !deadline || deadline < today) return null;
  const object = r.objetoCompra.replace(/\s+/g, " ").trim();
  // Só o objeto: a informação complementar de obras cita "folders" e afins sem comprar impressos.
  const match = relevance(object);
  if (!match) return null;
  const time = /T(\d{2}:\d{2})/.exec(r.dataEncerramentoProposta)?.[1];
  const until = `${deadline.split("-").reverse().join("/")}${time ? ` às ${time}` : ""}`;
  const value = r.valorTotalEstimado
    ? `Valor estimado: ${r.valorTotalEstimado.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}. ` : "";
  const result = candidateSchema.safeParse({
    kind: "public_purchase",
    companyName: clip(r.orgaoEntidade.razaoSocial.trim(), 200),
    description: clip(`Propostas até ${until} (${r.modalidadeNome ?? "compra pública"}): ${object}`, 1000),
    occursOn: deadline,
    city: r.unidadeOrgao.municipioNome?.slice(0, 80),
    sourceName: "PNCP",
    sourceUrl: `https://pncp.gov.br/app/editais/${r.orgaoEntidade.cnpj}/${r.anoCompra}/${r.sequencialCompra}`,
    evidence: clip(`PNCP ${r.numeroControlePNCP}. ${r.unidadeOrgao.nomeUnidade ?? ""}. ${value}Termo encontrado: "${match.term}". Objeto: ${object}`, 2000),
    score: match.score,
  });
  return result.success ? result.data : null;
}

export type Cursor = { modality: number; page: number };
export const START: Cursor = { modality: 0, page: 1 };
export type ScanOptions = {
  today: string; maxPages?: number; budgetMs?: number; pauseMs?: number; fetcher?: typeof fetch;
};
/** `next` nulo = terminou. `limited` = a API respondeu 429; continuar mais tarde de `next`. */
export type Scan = { candidates: Candidate[]; next: Cursor | null; limited: boolean; pages: number };

/** Lê até `maxPages` páginas (ou até gastar `budgetMs`) a partir do cursor. */
export async function scanPncp(cursor: Cursor, o: ScanOptions): Promise<Scan> {
  const { today, maxPages = 5, budgetMs = 25_000, pauseMs = 1500, fetcher = fetch } = o;
  const end = new Date(Date.parse(`${today}T00:00:00Z`) + HORIZON_DAYS * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
  const started = Date.now();
  const out: Scan = { candidates: [], next: cursor, limited: false, pages: 0 };
  while (out.next && out.pages < maxPages && Date.now() - started < budgetMs) {
    const { modality, page }: Cursor = out.next;
    if (out.pages) await new Promise((r) => setTimeout(r, pauseMs));
    const query = new URLSearchParams({
      dataFinal: end, uf: "SP", codigoModalidadeContratacao: String(MODALITIES[modality]),
      pagina: String(page), tamanhoPagina: String(PAGE_SIZE),
    });
    const res = await fetcher(`${BASE}?${query}`, {
      headers: { accept: "application/json", "user-agent": "radar-b2b/0.1" }, signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 429) { out.limited = true; break; }
    if (!res.ok) throw new Error(`PNCP respondeu ${res.status}`);
    // 204: nada aberto nesta modalidade.
    const body = res.status === 204 ? { data: [], totalPaginas: 0 }
      : z.object({ data: z.array(z.unknown()), totalPaginas: z.number() }).parse(await res.json());
    for (const raw of body.data) {
      const c = toCandidate(raw, today);
      if (c) out.candidates.push(c);
    }
    out.pages++;
    out.next = page < body.totalPaginas ? { modality, page: page + 1 }
      : modality + 1 < MODALITIES.length ? { modality: modality + 1, page: 1 } : null;
  }
  return out;
}

/** Varredura completa em uma chamada (leva minutos). O job diário usa scanPncp em partes. */
export const pncpConnector: Connector<ScanOptions & { waitMs?: number }> = {
  id: "pncp",
  name: "PNCP (compras públicas)",
  async collect({ waitMs = 30_000, ...options }) {
    const all: Candidate[] = [];
    let cursor: Cursor | null = START;
    for (let stalls = 0; cursor;) {
      const scan: Scan = await scanPncp(cursor, options);
      all.push(...scan.candidates);
      cursor = scan.next;
      stalls = scan.pages ? 0 : stalls + 1;
      if (stalls > 5) throw new Error("PNCP recusando por limite de requisições.");
      if (cursor) await new Promise((r) => setTimeout(r, scan.limited ? waitMs : (options.pauseMs ?? 1500)));
    }
    return all;
  },
};
