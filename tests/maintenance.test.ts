import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CLEANUP_KIND, jobs } from "@/modules/maintenance/jobs";
import { MAX_REMOVALS, removeOrphans } from "@/modules/maintenance/orphans";
import { canOfferRetry, retryBlock, safeError } from "@/modules/maintenance/retry";

const ws = "11111111-1111-4111-8111-111111111111";
const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const path = (folder: string, n: number) => `${ws}/${folder}/${id(n)}/${id(n)}.pdf`;
const NOW = Date.parse("2026-06-10T12:00:00Z");
const OLD = "2026-06-01T00:00:00Z";

type File = { path: string; created_at?: string | null };
type Fake = {
  files: File[];
  refs?: Partial<Record<"attachments" | "art_versions", string[]>>;
  /** Resposta alterada por tabela; `call` começa em 1. */
  query?: (table: string, call: number) => object | undefined;
  listError?: (prefix: string, offset: number) => boolean;
};

function fake(o: Fake) {
  const removed: string[][] = [];
  const calls: Record<string, number> = {};
  const list = async (prefix: string, { limit, offset }: { limit: number; offset: number }) => {
    if (o.listError?.(prefix, offset)) return { data: null, error: { message: "indisponível" } };
    const children = new Map<string, object>();
    for (const f of o.files.filter((f) => f.path.startsWith(`${prefix}/`))) {
      const [name, ...rest] = f.path.slice(prefix.length + 1).split("/");
      children.set(name, rest.length ? { name, id: null } : { name, id: name, created_at: f.created_at === undefined ? OLD : f.created_at });
    }
    return { data: [...children.values()].slice(offset, offset + limit), error: null };
  };
  const db = {
    storage: { from: () => ({ list, remove: async (paths: string[]) => { removed.push(paths); return { error: null }; } }) },
    from: (table: "attachments" | "art_versions") => ({
      select: () => ({
        in: async (_: string, paths: string[]) => {
          calls[table] = (calls[table] ?? 0) + 1;
          const override = o.query?.(table, calls[table]);
          if (override) return override;
          const data = (o.refs?.[table] ?? []).filter((p) => paths.includes(p)).map((storage_path) => ({ storage_path }));
          return { data, error: null, count: data.length };
        },
      }),
    }),
  } as unknown as SupabaseClient;
  return { db, removed };
}
const run = (db: SupabaseClient) => removeOrphans(db, ws, { now: NOW });

describe("limpeza de arquivos soltos", () => {
  it("nunca apaga arquivo referenciado em anexos ou artes", async () => {
    const attached = [path("quote-requests", 1), path("opportunities", 2)], art = path("art", 3);
    const orphan = path("art", 4);
    const { db, removed } = fake({
      files: [...attached, art, orphan].map((p) => ({ path: p })),
      refs: { attachments: attached, art_versions: [art] },
    });
    await run(db);
    expect(removed).toEqual([[orphan]]);
  });

  it("não apaga o que foi referenciado durante a varredura", async () => {
    const p = path("art", 1);
    const { db, removed } = fake({
      files: [{ path: p }],
      query: (t, call) => t === "art_versions" && call === 2 ? { data: [{ storage_path: p }], error: null, count: 1 } : undefined,
    });
    await run(db);
    expect(removed).toEqual([]);
  });

  it.each(["attachments", "art_versions"])("não apaga nada se %s falhar ou vier incompleta", async (table) => {
    for (const bad of [
      { data: null, error: { message: "x" }, count: null }, { data: null, error: null, count: 0 },
      { data: [], error: null, count: 2 }, { data: [], error: null, count: null },
    ]) {
      for (const failing of [1, 2]) {
        const { db, removed } = fake({
          files: [{ path: path("art", 1) }], query: (t, call) => t === table && call === failing ? bad : undefined,
        });
        await expect(run(db)).rejects.toThrow();
        expect(removed).toEqual([]);
      }
    }
  });

  it("erro de listagem em página posterior não apaga nada", async () => {
    const { db, removed } = fake({
      files: Array.from({ length: 101 }, (_, i) => ({ path: path("quote-requests", i) })),
      listError: (_, offset) => offset > 0,
    });
    await expect(run(db)).rejects.toThrow();
    expect(removed).toEqual([]);
  });

  it("mantém recentes, sem data e caminhos fora do padrão", async () => {
    const { db, removed } = fake({
      files: [
        { path: path("art", 1), created_at: new Date(NOW - 23 * 3_600_000).toISOString() },
        { path: path("art", 2), created_at: null },
        { path: path("art", 3), created_at: "ontem" },
        { path: `${ws}/art/${id(4)}/manual.pdf` },
        { path: `${ws}/outra/${id(5)}/${id(5)}.pdf` },
      ],
    });
    await run(db);
    expect(removed).toEqual([]);
  });

  it("pagina a listagem e respeita o limite por execução", async () => {
    // Todos na mesma subpasta: exercita a paginação (100 por página).
    const files = Array.from({ length: 130 }, (_, i) => ({ path: `${ws}/art/${id(0)}/${id(i)}.pdf` }));
    const kept = files.slice(0, 120).map((f) => f.path);
    const paged = fake({ files, refs: { art_versions: kept } });
    await run(paged.db);
    expect(paged.removed[0].sort()).toEqual(files.slice(120).map((f) => f.path));
    const capped = fake({ files });
    await run(capped.db);
    expect(capped.removed).toHaveLength(1);
    expect(capped.removed[0]).toHaveLength(MAX_REMOVALS);
  });

  it("agenda uma limpeza por operação e por dia", async () => {
    const keys: string[] = [];
    const db = {
      from: (t: string) => t === "radar_settings"
        ? { select: () => ({ eq: async () => ({ data: [], error: null }) }) }
        : t === "workspaces"
        ? { select: () => ({ order: () => ({ limit: async () => ({ data: [{ id: ws }], error: null }) }) }) }
        : { upsert: async (row: { dedupe_key: string; kind: string }) => { expect(row.kind).toBe(CLEANUP_KIND); keys.push(row.dedupe_key); return { error: null }; } },
    } as unknown as SupabaseClient;
    await jobs.schedule!(db);
    await jobs.schedule!(db);
    expect(new Set(keys).size).toBe(1);
  });
});

describe("reprocessamento", () => {
  const db = (rows: Record<string, object | null>) => ({
    from: (table: string) => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: rows[table] ?? null, error: null }) };
      return q;
    },
  }) as unknown as SupabaseClient;
  const send = { kind: "whatsapp_scheduled_send", payload: { messageId: id(1) } };
  const step = { kind: "whatsapp_sequence_step", payload: { sequenceId: id(1), step: 0 } };
  const message = (status: string, status_detail: string | null = null) => ({ status, status_detail });
  const active = { status: "active", step: 0 };

  it("recusa mensagem enviada, em envio ou com resultado desconhecido", async () => {
    for (const m of [message("accepted"), message("queued", "Enviando"), message("queued", "Resultado desconhecido: confira"), null]) {
      expect(await retryBlock(db({ messages: m }), ws, send)).toBeTruthy();
    }
    expect(await retryBlock(db({ messages: message("failed", "x") }), ws, send)).toBeNull();
    expect(await retryBlock(db({ sequences: active, messages: message("queued", "Enviando") }), ws, step)).toBeTruthy();
    expect(await retryBlock(db({ sequences: { status: "active", step: 1 } }), ws, step)).toBeTruthy();
    expect(await retryBlock(db({ sequences: active }), ws, step)).toBeNull();
  });

  it("não reprocessa conversão nem tipo desconhecido", async () => {
    for (const kind of ["ads.conversion", "outro"]) {
      expect(canOfferRetry(kind)).toBe(false);
      expect(await retryBlock(db({}), ws, { kind, payload: {} })).toBeTruthy();
    }
  });

  it("mascara dados sensíveis no erro", () => {
    const shown = safeError("falha ana@x.com 11999998888 https://a.com/b?access_token=abc Bearer zzz token=abc123");
    for (const secret of ["ana@x.com", "11999998888", "abc", "zzz"]) expect(shown).not.toContain(secret);
    const plain = safeError('access_token=abc1 client_secret: xyz2 "api_key":"qwe3"');
    for (const secret of ["abc1", "xyz2", "qwe3"]) expect(plain).not.toContain(secret);
  });
});
