/**
 * Consulta e busca na API pública do Minha Receita (dados abertos do CNPJ).
 * https://docs.minhareceita.org — sem chave, sem garantia de disponibilidade.
 * A resposta traz sócios, e-mail e telefones: só os campos de `Company` saem deste arquivo.
 */
import { z } from "zod";
import { zoneOf, type Zone } from "./zones";

export const BASE = "https://minhareceita.org";
export const SOURCE = "Minha Receita (dados abertos da Receita Federal)";
export const MAX_LOOKUP = 30;
export const PAGE_SIZE = 50;
/** O filtro de zona é nosso (a fonte não filtra por CEP): pede páginas maiores, que levam o mesmo tempo. */
export const ZONE_PAGE_SIZE = 500;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type Deps = { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; now?: () => number };
export type Company = {
  cnpj: string; name: string; tradeName: string | null; cnae: string | null; cnaeLabel: string | null;
  city: string | null; state: string | null; size: string | null; status: string | null;
  district: string | null; zone: Zone | null;
};

const text = z.string().nullish();
const raw = z.object({
  cnpj: z.string(), razao_social: z.string().min(1), nome_fantasia: text,
  cnae_fiscal: z.union([z.number(), z.string()]).nullish(), cnae_fiscal_descricao: text,
  municipio: text, uf: text, porte: text, descricao_situacao_cadastral: text, bairro: text, cep: z.union([z.number(), z.string()]).nullish(),
});

/** Razão social de MEI costuma terminar com o CPF do titular: não guardamos. */
const withoutCpf = (s: string) => s.replace(/[\s-]*(\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2}|\*{3}[\d.]+[\d*-]*)\s*$/, "").trim();

export function toCompany(data: unknown): Company | null {
  const r = raw.safeParse(data);
  if (!r.success) return null;
  const d = r.data, name = withoutCpf(d.razao_social);
  if (!name) return null;
  return {
    cnpj: d.cnpj.replace(/[./-]/g, "").toUpperCase(), name,
    tradeName: withoutCpf(d.nome_fantasia ?? "") || null,
    cnae: d.cnae_fiscal ? String(d.cnae_fiscal).padStart(7, "0") : null,
    cnaeLabel: d.cnae_fiscal_descricao || null, city: d.municipio || null, state: d.uf || null,
    size: d.porte || null, status: d.descricao_situacao_cadastral || null, district: d.bairro || null,
    zone: zoneOf(d.cep ? String(d.cep).padStart(8, "0") : null, d.municipio, d.uf),
  };
}

const get = (url: string, deps: Deps, timeout = 8000) =>
  (deps.fetch ?? fetch)(url, { cache: "no-store", headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeout) });

export type Lookup =
  | { cnpj: string; ok: true; company: Company }
  | { cnpj: string; ok: false; reason: string };

/**
 * Consulta vários CNPJs (3 por vez). Para tudo se a API recusar (429/403) e não começa
 * consulta nova depois do prazo, para caber no tempo da função da Vercel.
 */
export async function lookupMany(cnpjs: string[], deps: Deps = {}, budgetMs = 40_000): Promise<Lookup[]> {
  const now = deps.now ?? Date.now, deadline = now() + budgetMs;
  const out: Lookup[] = new Array(cnpjs.length);
  let next = 0, refused = false;
  const one = async (cnpj: string): Promise<Lookup> => {
    const no = (reason: string) => ({ cnpj, ok: false as const, reason });
    try {
      const res = await get(`${BASE}/${cnpj}`, deps);
      if (res.status === 404) return no("Não encontrado na base.");
      if (res.status === 429 || res.status === 403) { refused = true; return no("A API recusou a consulta. Tente mais tarde."); }
      if (!res.ok) return no(`API indisponível (${res.status}).`);
      const company = toCompany(await res.json());
      return company && company.cnpj === cnpj ? { cnpj, ok: true, company } : no("Resposta inesperada da API.");
    } catch {
      return no("A API não respondeu a tempo.");
    }
  };
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < cnpjs.length) {
      const i = next++;
      out[i] = refused || now() >= deadline
        ? { cnpj: cnpjs[i], ok: false, reason: "Não consultado: envie novamente." }
        : await one(cnpjs[i]);
    }
  }));
  return out;
}

export type SearchQuery = { uf: string; cnae: string; secondary?: boolean; cityCode?: string | null; cursor?: string | null; limit?: number };
export type SearchPage =
  | { companies: Company[]; inactive: number; cursor: string | null; job?: undefined }
  | { job: string };

export function searchUrl(q: SearchQuery) {
  const p = new URLSearchParams({ uf: q.uf, [q.secondary ? "cnae" : "cnae_fiscal"]: q.cnae, limit: String(q.limit ?? PAGE_SIZE) });
  if (q.cityCode) p.set("municipio", q.cityCode);
  if (q.cursor) p.set("cursor", q.cursor);
  return `${BASE}/?${p}`;
}

/**
 * Uma página da busca. Buscas amplas voltam 202 com um token: esperamos o Retry-After
 * até o prazo; se não terminar, devolve o token para consultar depois (nunca reenvia a busca).
 */
export async function search(q: SearchQuery, deps: Deps = {}, job?: string | null, budgetMs = 30_000): Promise<SearchPage> {
  const now = deps.now ?? Date.now, deadline = now() + budgetMs;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let url = job ? `${BASE}/?${new URLSearchParams({ job })}` : searchUrl(q);
  let token = job ?? null;
  for (;;) {
    let res: Response;
    try { res = await get(url, deps, 15_000); }
    catch { if (token) return { job: token }; throw new Error("A API não respondeu a tempo. Tente novamente."); }
    if (res.status === 202) {
      token = z.object({ job: z.string().min(1) }).parse(await res.json()).job;
      url = `${BASE}/?${new URLSearchParams({ job: token })}`;
      const wait = (Number(res.headers.get("retry-after")) || 15) * 1000;
      if (now() + wait >= deadline) return { job: token };
      await sleep(wait);
      continue;
    }
    if (res.status === 410 || res.status === 409) throw new Error("A busca expirou. Comece novamente pela primeira página.");
    if (res.status === 408) throw new Error("Busca ampla demais: informe a cidade.");
    if (!res.ok) throw new Error(`A busca está indisponível agora (${res.status}). Tente mais tarde.`);
    const body = z.object({ data: z.array(z.unknown()).nullish(), cursor: z.string().nullish() }).parse(await res.json());
    const all = (body.data ?? []).map(toCompany).filter((c): c is Company => c !== null);
    const companies = all.filter((c) => c.status === "ATIVA");
    return { companies, inactive: all.length - companies.length, cursor: body.cursor || null };
  }
}

export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Código IBGE do município, pela API de localidades do IBGE. */
export async function cityCode(uf: string, city: string, deps: Deps = {}): Promise<string> {
  const res = await get(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${encodeURIComponent(uf)}/municipios`, deps)
    .catch(() => null);
  if (!res?.ok) throw new Error("Não foi possível consultar as cidades no IBGE. Tente novamente.");
  const list = z.array(z.object({ id: z.number(), nome: z.string() })).parse(await res.json());
  const found = list.find((m) => fold(m.nome) === fold(city));
  if (!found) throw new Error(`Cidade "${city}" não encontrada em ${uf}.`);
  return String(found.id);
}
