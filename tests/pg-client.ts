/**
 * Subconjunto do supabase-js sobre o PGlite, para testar serviços contra o banco real das migrações.
 * Sem relacionamentos embutidos no select (lança erro). Roda como dono do banco: não testa RLS.
 */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

type Result = { data: unknown; error: { message: string; code?: string } | null; count?: number | null };
const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Error(`pg-client: identificador não suportado: ${s}`);
  return `"${s}"`;
};
const columns = (s: string) => (s === "*" ? "*" : s.split(",").map((c) => ident(c.trim())).join(","));

export function pgClient(pg: PGlite): SupabaseClient {
  const types = new Map<string, Map<string, string>>();
  async function columnTypes(table: string) {
    if (!types.has(table)) {
      const { rows } = await pg.query<{ column_name: string; data_type: string }>(
        "select column_name, data_type from information_schema.columns where table_schema='public' and table_name=$1", [table]);
      types.set(table, new Map(rows.map((r) => [r.column_name, r.data_type])));
    }
    return types.get(table)!;
  }

  class Query implements PromiseLike<Result> {
    private action: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    private cols = "*"; private returning = false; private payload: Record<string, unknown>[] = [];
    private where: ((add: (v: unknown) => string) => string)[] = [];
    private orders: string[] = []; private max?: number; private skip?: number;
    private mode: "many" | "single" | "maybe" = "many"; private head = false; private counting = false;
    private conflict?: string; private ignore = false;
    constructor(private table: string) {}

    select(cols = "*", o?: { count?: string; head?: boolean }) {
      this.cols = cols; this.head = Boolean(o?.head); this.counting = Boolean(o?.count);
      if (this.action !== "select") this.returning = true;
      return this;
    }
    insert(v: object | object[]) { this.action = "insert"; this.payload = [v].flat() as Record<string, unknown>[]; return this; }
    upsert(v: object | object[], o?: { onConflict?: string; ignoreDuplicates?: boolean }) {
      this.insert(v); this.action = "upsert"; this.conflict = o?.onConflict; this.ignore = Boolean(o?.ignoreDuplicates); return this;
    }
    update(v: object) { this.action = "update"; this.payload = [v as Record<string, unknown>]; return this; }
    delete() { this.action = "delete"; return this; }

    private cmp(col: string, op: string, v: unknown) { this.where.push((add) => `${ident(col)} ${op} ${add(v)}`); return this; }
    eq(c: string, v: unknown) { return this.cmp(c, "=", v); }
    neq(c: string, v: unknown) { return this.cmp(c, "<>", v); }
    gt(c: string, v: unknown) { return this.cmp(c, ">", v); }
    gte(c: string, v: unknown) { return this.cmp(c, ">=", v); }
    lt(c: string, v: unknown) { return this.cmp(c, "<", v); }
    lte(c: string, v: unknown) { return this.cmp(c, "<=", v); }
    like(c: string, v: string) { return this.cmp(c, "like", v); }
    ilike(c: string, v: string) { return this.cmp(c, "ilike", v); }
    is(c: string, v: null | boolean) { this.where.push(() => `${ident(c)} is ${v === null ? "null" : v}`); return this; }
    not(c: string, op: string, v: unknown) {
      if (op === "in") {
        const list = String(v).replace(/^\(|\)$/g, "").split(",");
        this.where.push((add) => `${ident(c)} not in (${list.map(add).join(",")})`); return this;
      }
      if (op === "is") { this.where.push(() => `${ident(c)} is not ${v === null ? "null" : v}`); return this; }
      const sql = { eq: "<>", in: "in" }[op];
      if (op === "eq") return this.cmp(c, sql!, v);
      if (op === "like") { this.where.push((add) => `${ident(c)} not like ${add(v)}`); return this; }
      throw new Error(`pg-client: not(${op}) não suportado`);
    }
    in(c: string, list: unknown[]) {
      this.where.push((add) => (list.length ? `${ident(c)} in (${list.map(add).join(",")})` : "false"));
      return this;
    }
    /** Só "col.op.valor" separados por vírgula (is, eq, lt, lte, gt, gte). */
    or(expr: string) {
      this.where.push((add) => "(" + expr.split(",").map((part) => {
        const [c, op, ...rest] = part.split(".");
        const v = rest.join(".");
        if (op === "is") return `${ident(c)} is null`;
        const sql = { eq: "=", lt: "<", lte: "<=", gt: ">", gte: ">=" }[op];
        if (!sql) throw new Error(`pg-client: or(${op}) não suportado`);
        return `${ident(c)} ${sql} ${add(v)}`;
      }).join(" or ") + ")");
      return this;
    }
    order(c: string, o?: { ascending?: boolean; nullsFirst?: boolean }) {
      this.orders.push(`${ident(c)} ${o?.ascending === false ? "desc" : "asc"}${o?.nullsFirst === undefined ? "" : o.nullsFirst ? " nulls first" : " nulls last"}`);
      return this;
    }
    limit(n: number) { this.max = n; return this; }
    range(a: number, b: number) { this.skip = a; this.max = b - a + 1; return this; }
    single() { this.mode = "single"; return this; }
    maybeSingle() { this.mode = "maybe"; return this; }

    private async run(): Promise<Result> {
      const table = `public.${ident(this.table)}`;
      const kinds = await columnTypes(this.table);
      const params: unknown[] = [];
      const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
      const value = (col: string, v: unknown) =>
        add(v !== null && v !== undefined && kinds.get(col)?.startsWith("json") ? JSON.stringify(v) : v ?? null);
      const where = () => (this.where.length ? ` where ${this.where.map((w) => w(add)).join(" and ")}` : "");
      let sql: string;
      if (this.action === "select") {
        if (this.head) {
          const { rows } = await pg.query<{ n: string }>(`select count(*) n from ${table}${where()}`, params);
          return { data: null, error: null, count: Number(rows[0].n) };
        }
        sql = `select ${columns(this.cols)} from ${table}${where()}`;
        if (this.orders.length) sql += ` order by ${this.orders.join(",")}`;
        if (this.max !== undefined) sql += ` limit ${Number(this.max)}`;
        if (this.skip) sql += ` offset ${Number(this.skip)}`;
      } else {
        if (this.action === "update") {
          const set = Object.entries(this.payload[0]).filter(([, v]) => v !== undefined).map(([k, v]) => `${ident(k)} = ${value(k, v)}`);
          sql = `update ${table} set ${set.join(",")}${where()}`;
        } else if (this.action === "delete") {
          sql = `delete from ${table}${where()}`;
        } else {
          if (!this.payload.length) return { data: [], error: null };
          const keys = [...new Set(this.payload.flatMap((r) => Object.keys(r).filter((k) => r[k] !== undefined)))];
          const values = this.payload.map((r) => `(${keys.map((k) => (r[k] === undefined ? "default" : value(k, r[k]))).join(",")})`);
          sql = `insert into ${table} (${keys.map(ident).join(",")}) values ${values.join(",")}`;
          if (this.action === "upsert") {
            const target = this.conflict ? `(${this.conflict.split(",").map((c) => ident(c.trim())).join(",")})` : "";
            const set = keys.map((k) => `${ident(k)} = excluded.${ident(k)}`).join(",");
            sql += ` on conflict ${target} ${this.ignore ? "do nothing" : `do update set ${set}`}`;
          }
        }
        if (this.returning) sql += ` returning ${columns(this.cols)}`;
      }
      const res = await pg.query(sql, params);
      const rows = res.rows.map(plain);
      if (this.action !== "select" && !this.returning) return { data: null, error: null };
      if (this.mode === "many") return { data: rows, error: null, count: this.counting ? rows.length : null };
      if (rows.length > 1 || (this.mode === "single" && !rows.length)) {
        return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned", code: "PGRST116" } };
      }
      return { data: rows[0] ?? null, error: null };
    }

    then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) {
      return this.run().catch((e: { message: string; code?: string }): Result => {
        if (e.message.startsWith("pg-client:")) throw e;
        return { data: null, error: { message: e.message, code: e.code }, count: null };
      }).then(ok, bad);
    }
  }

  /** PostgREST devolve datas como texto. */
  function plain(row: unknown) {
    return Object.fromEntries(Object.entries(row as Record<string, unknown>).map(([k, v]) =>
      [k, v instanceof Date ? v.toISOString() : typeof v === "bigint" ? Number(v) : v]));
  }

  async function rpc(fn: string, args: Record<string, unknown> = {}): Promise<Result> {
    const keys = Object.keys(args);
    try {
      const meta = await pg.query<{ proretset: boolean; typtype: string }>(
        "select p.proretset, t.typtype from pg_proc p join pg_type t on t.oid = p.prorettype join pg_namespace n on n.oid = p.pronamespace where n.nspname='public' and p.proname=$1", [fn]);
      const call = `public.${ident(fn)}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(",")})`;
      const values = keys.map((k) => args[k]);
      if (meta.rows[0]?.proretset) {
        const { rows } = await pg.query(`select * from ${call}`, values);
        return { data: rows.map(plain), error: null };
      }
      const { rows } = await pg.query<{ r: unknown }>(`select ${call} as r`, values);
      return { data: rows[0].r, error: null };
    } catch (e) {
      return { data: null, error: { message: (e as Error).message } };
    }
  }

  return { from: (t: string) => new Query(t), rpc } as unknown as SupabaseClient;
}
