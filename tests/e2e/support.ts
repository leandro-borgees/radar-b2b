/**
 * Apoio dos roteiros E2E: banco PGlite das migrações reais, cliente no formato do supabase-js
 * (com o relacionamento embutido "para um" que o pg-client não cobre), Storage em memória e
 * rede simulada. Qualquer endereço sem resposta registrada falha: nada sai da máquina.
 */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pgClient } from "../pg-client";

export class Redirect extends Error {
  constructor(public url: string) { super(`redirect ${url}`); }
}

export type Call = { url: string; method: string; body: string };

export const net = {
  calls: [] as Call[],
  /** Páginas do coletor (transporte do safeFetch). */
  pages: new Map<string, { status?: number; type?: string; body: string }>(),
  /** Respostas de fetch (IA, PNCP, Storage). A primeira que devolver algo vale. */
  routes: [] as ((url: string, init?: RequestInit) => Response | undefined)[],
  reset() { this.calls = []; this.pages.clear(); this.routes = []; },
  async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = String(input instanceof Request ? input.url : input);
    net.calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : "" });
    for (const route of net.routes) {
      const res = route(url, init);
      if (res) return res;
    }
    throw new Error(`rede externa bloqueada no teste: ${url}`);
  },
  async transport(url: URL) {
    net.calls.push({ url: url.href, method: "GET", body: "" });
    const page = net.pages.get(url.href) ?? (url.pathname === "/robots.txt" ? { status: 404, body: "" } : undefined);
    if (!page) throw new Error(`rede externa bloqueada no teste: ${url.href}`);
    return { status: page.status ?? 200, headers: { "content-type": page.type ?? "text/html; charset=utf-8" }, body: Buffer.from(page.body) };
  },
};

/** Resposta no formato da API Responses da OpenAI, como o cliente de IA lê. */
export const aiReply = (value: unknown) => Response.json({
  status: "completed", usage: { total_tokens: 100, input_tokens: 80, output_tokens: 20 },
  output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }],
});

// Sem onConflict o PostgREST usa a chave primária; o pg-client precisa dela escrita.
const PRIMARY_KEY: Record<string, string> = { quote_version_costs: "quote_version_id", radar_settings: "workspace_id" };
const FK: Record<string, string> = { workspaces: "workspace_id", opportunities: "opportunity_id", products: "product_id" };

export const faults: { table: string; action: "select" | "insert"; times: number }[] = [];

export function testClient(pg: PGlite): SupabaseClient {
  const base = pgClient(pg);
  const files = new Map<string, Uint8Array>();

  /* eslint-disable @typescript-eslint/no-explicit-any -- proxy sobre o construtor de consultas */
  const wrap = (table: string, query: any): any => {
    let embeds: { name: string; cols: string }[] = [];
    let action: "select" | "insert" = "select";
    const proxy: any = new Proxy(query, {
      get(target, key: string) {
        if (key === "then") {
          return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run(target).then(ok, bad);
        }
        return (...args: any[]) => {
          if (key === "insert" || key === "upsert") action = "insert";
          if (key === "upsert" && !args[1]?.onConflict) args = [args[0], { ...args[1], onConflict: PRIMARY_KEY[table] ?? "id" }];
          if (key === "select" && typeof args[0] === "string" && args[0].includes("(")) {
            let cols: string = args[0];
            embeds = [...cols.matchAll(/(\w+)(?:!inner)?\(([^)]*)\)/g)].map((m) => ({ name: m[1], cols: m[2] }));
            cols = cols.replace(/,?\s*\w+(?:!inner)?\([^)]*\)/g, "").trim();
            for (const e of embeds) {
              if (cols !== "*" && !cols.split(",").map((c) => c.trim()).includes(FK[e.name])) cols += `,${FK[e.name]}`;
            }
            args = [cols.replace(/^,/, ""), args[1]];
          }
          target[key](...args);
          return proxy;
        };
      },
    });
    async function run(target: any) {
      const fault = faults.find((f) => f.table === table && f.action === action && f.times > 0);
      if (fault) {
        fault.times--;
        return { data: null, error: { message: `falha simulada em ${table}` } };
      }
      const res = await target;
      if (!embeds.length || !res.data) return res;
      for (const row of [res.data].flat() as Record<string, unknown>[]) {
        for (const e of embeds) {
          const found = await base.from(e.name).select(e.cols).eq("id", row[FK[e.name]]).maybeSingle();
          row[e.name] = found.data;
        }
      }
      return res;
    }
    return proxy;
  };

  const bucket = {
    async createSignedUploadUrl(path: string) { return { data: { token: "envio", path }, error: null }; },
    async createSignedUrl(path: string) {
      return files.has(path)
        ? { data: { signedUrl: `https://storage.teste.invalid/${path}` }, error: null }
        : { data: null, error: { message: "não encontrado" } };
    },
    async upload(path: string, bytes: Uint8Array) { files.set(path, bytes); return { data: { path }, error: null }; },
    async remove(paths: string[]) { paths.forEach((p) => files.delete(p)); return { data: null, error: null }; },
  };

  return {
    from: (table: string) => wrap(table, base.from(table)),
    rpc: base.rpc.bind(base),
    storage: { from: () => bucket },
    files,
  } as unknown as SupabaseClient;
}

export const storageFiles = (db: SupabaseClient) => (db as unknown as { files: Map<string, Uint8Array> }).files;

export function form(values: Record<string, string | string[]>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) for (const x of [v].flat()) f.append(k, x);
  return f;
}

/** Executa uma server action e devolve o endereço do redirecionamento, já decodificado. */
export async function redirected(action: Promise<unknown>) {
  try { await action; }
  catch (e) {
    if (e instanceof Redirect) return decodeURIComponent(e.url);
    throw e;
  }
  return null;
}
