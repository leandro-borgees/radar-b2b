/**
 * Supabase FALSO para abrir as telas sem projeto real: o suficiente de PostgREST, Auth e Storage
 * sobre PGlite com as migrações do projeto. Cada requisição roda com o papel do token (RLS vale).
 * Só para teste local: não valida senha nem assinatura. Não é uma cópia fiel do PostgREST.
 */
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export const USER = { id: "00000000-0000-4000-8000-000000000001", email: "dono@ficticio.invalid" };
export const SERVICE_KEY = "chave-de-servico-falsa";
export const ANON_KEY = "chave-publica-falsa";
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const exp = () => Math.floor(Date.now() / 1000) + 86_400;
const authUser = { ...USER, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
export const session = () => ({
  access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: USER.id, role: "authenticated", exp: exp() })}.assinatura`,
  token_type: "bearer", expires_in: 86_400, expires_at: exp(), refresh_token: "renovacao-falsa", user: authUser,
});

class Fail extends Error {
  constructor(message: string, public code = "PGRST100", public status = 400) { super(message); }
}

type Fk = { conname: string; child: string; parent: string; cols: string[]; refs: string[]; one: boolean };
type Schema = { types: Map<string, Map<string, string>>; pk: Map<string, string[]>; fks: Fk[] };

async function loadSchema(pg: PGlite): Promise<Schema> {
  const types = new Map<string, Map<string, string>>();
  const cols = await pg.query<{ t: string; c: string; ty: string }>(`select c.relname t, a.attname c, format_type(a.atttypid, a.atttypmod) ty
    from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','v') and a.attnum>0 and not a.attisdropped`);
  for (const r of cols.rows) (types.get(r.t) ?? types.set(r.t, new Map()).get(r.t)!).set(r.c, r.ty);
  const names = (rel: string, key: string) => `(select array_agg(a.attname::text order by u.ord) from unnest(k.${key}) with ordinality u(n,ord)
    join pg_attribute a on a.attrelid=k.${rel} and a.attnum=u.n)`;
  const fks = await pg.query<Fk>(`select k.conname, c.relname child, p.relname parent, ${names("conrelid", "conkey")} cols, ${names("confrelid", "confkey")} refs,
    exists(select 1 from pg_index i where i.indrelid=k.conrelid and i.indisunique and i.indpred is null
      and i.indkey::int2[] @> k.conkey and i.indnkeyatts = cardinality(k.conkey)) one
    from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_class p on p.oid=k.confrelid
    join pg_namespace n on n.oid=c.relnamespace join pg_namespace m on m.oid=p.relnamespace
    where k.contype='f' and n.nspname='public' and m.nspname='public'`);
  const pks = await pg.query<{ t: string; cols: string[] }>(`select c.relname t, ${names("conrelid", "conkey")} cols
    from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace where k.contype='p' and n.nspname='public'`);
  return { types, fks: fks.rows, pk: new Map(pks.rows.map((r) => [r.t, r.cols])) };
}

const q = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Fail(`identificador não suportado: ${s}`);
  return `"${s}"`;
};
/** Divide nas vírgulas de primeiro nível (fora de parênteses e aspas). */
function split(s: string) {
  const out: string[] = []; let depth = 0, quoted = false, cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && quoted) { cur += c + s[++i]; continue; }
    if (c === '"') quoted = !quoted;
    if (!quoted && (c === "(" || c === "{")) depth++;
    if (!quoted && (c === ")" || c === "}")) depth--;
    if (c === "," && !depth && !quoted) { out.push(cur); cur = ""; } else cur += c;
  }
  if (cur) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}
const unquote = (v: string) => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, "$1") : v);

type Node = {
  table: string; alias: string; cols: string[];
  embeds: { key: string; inner: boolean; many: boolean; on: [string, string][]; node: Node }[];
  filters: [string, string][]; order?: string; limit?: number; offset?: number;
};

function parseSelect(s: Schema, table: string, select: string, seq: { n: number }): Node {
  if (!s.types.has(table)) throw new Fail(`tabela inexistente: ${table}`, "42P01", 404);
  const node: Node = { table, alias: `t${seq.n++}`, cols: [], embeds: [], filters: [] };
  for (const item of split(select)) {
    const m = /^(?:(\w+):)?(\w+)((?:!\w+)*)\s*\(([\s\S]*)\)$/.exec(item);
    if (!m) {
      const c = /^(?:(\w+):)?(\*|\w+)(?:::(\w+))?$/.exec(item);
      if (!c) throw new Fail(`select não suportado: ${item}`);
      if (c[2] === "*") node.cols.push(`${node.alias}.*`);
      else {
        if (!s.types.get(table)!.has(c[2])) throw new Fail(`column ${table}.${c[2]} does not exist`, "42703");
        node.cols.push(`${node.alias}.${q(c[2])}${c[3] ? `::${c[3]}` : ""} as ${q(c[1] ?? c[2])}`);
      }
      continue;
    }
    const [, alias, name, bangs, sub] = m;
    const hints = bangs.split("!").filter(Boolean);
    const inner = hints.includes("inner");
    const hint = hints.find((h) => h !== "inner" && h !== "left");
    const found = [
      ...s.fks.filter((f) => f.child === table && f.parent === name).map((f) => ({ f, many: false, on: f.cols.map((c, i) => [c, f.refs[i]] as [string, string]) })),
      ...s.fks.filter((f) => f.child === name && f.parent === table).map((f) => ({ f, many: !f.one, on: f.refs.map((c, i) => [c, f.cols[i]] as [string, string]) })),
    ].filter((r) => !hint || r.f.conname === hint || r.f.cols.includes(hint));
    if (!found.length) throw new Fail(`sem relacionamento entre '${table}' e '${name}'`, "PGRST200");
    if (found.length > 1) {
      throw new Fail(`Could not embed: more than one relationship between '${table}' and '${name}' (${found.map((r) => r.f.conname).join(", ")})`, "PGRST201", 300);
    }
    node.embeds.push({ key: alias ?? name, inner, many: found[0].many, on: found[0].on, node: parseSelect(s, name, sub || "*", seq) });
  }
  return node;
}

/** Encontra o embed citado em "rel.sub.coluna". */
function at(root: Node, path: string[]) {
  let node = root;
  for (const p of path) {
    const e = node.embeds.find((x) => x.key === p || x.node.table === p);
    if (!e) throw new Fail(`filtro em relacionamento ausente do select: ${p}`, "PGRST108");
    node = e.node;
  }
  return node;
}

function sqlBuilder(s: Schema) {
  const params: string[] = [];
  const add = (v: string, type: string) => { params.push(v); return `$${params.length}::text::${type}`; };

  function condition(table: string, alias: string, col: string, expr: string): string {
    if (col === "or" || col === "and") {
      const parts = split(expr.replace(/^\(([\s\S]*)\)$/, "$1")).map((p) => {
        const g = /^(not\.)?(and|or)(\([\s\S]*\))$/.exec(p);
        if (g) return `${g[1] ? "not " : ""}${condition(table, alias, g[2], g[3])}`;
        const dot = p.indexOf(".");
        return condition(table, alias, p.slice(0, dot), p.slice(dot + 1));
      });
      return `(${parts.join(` ${col} `)})`;
    }
    const type = s.types.get(table)!.get(col);
    if (!type) throw new Fail(`column ${table}.${col} does not exist`, "42703");
    const negate = expr.startsWith("not.");
    if (negate) expr = expr.slice(4);
    const dot = expr.indexOf(".");
    const op = expr.slice(0, dot), raw = expr.slice(dot + 1), ref = `${alias}.${q(col)}`;
    const simple: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };
    let out: string;
    if (simple[op]) out = `${ref} ${simple[op]} ${add(unquote(raw), type)}`;
    else if (op === "like" || op === "ilike") out = `${ref}::text ${op} ${add(unquote(raw).replace(/\*/g, "%"), "text")}`;
    else if (op === "is") {
      if (!/^(null|true|false|unknown)$/.test(raw)) throw new Fail(`is.${raw}`);
      out = `${ref} is ${raw}`;
    } else if (op === "in") {
      const list = split(raw.replace(/^\(([\s\S]*)\)$/, "$1")).map(unquote);
      out = list.length ? `${ref} in (${list.map((v) => add(v, type)).join(",")})` : "false";
    } else if (op === "cs" || op === "cd" || op === "ov") {
      out = `${ref} ${{ cs: "@>", cd: "<@", ov: "&&" }[op]} ${add(raw, type)}`;
    } else throw new Fail(`operador não suportado: ${op}`);
    return negate ? `not (${out})` : out;
  }

  const join = (node: Node, e: Node["embeds"][number]) => e.on.map(([p, c]) => `${node.alias}.${q(p)} = ${e.node.alias}.${q(c)}`);
  function where(node: Node, extra: string[] = []): string {
    const all = [...extra, ...node.filters.map(([c, v]) => condition(node.table, node.alias, c, v))];
    for (const e of node.embeds) {
      if (e.inner) all.push(`exists (select 1 from public.${q(e.node.table)} ${e.node.alias} ${where(e.node, join(node, e))})`);
    }
    return all.length ? `where ${all.join(" and ")}` : "";
  }
  function tail(node: Node) {
    let out = "";
    if (node.order) {
      out += " order by " + split(node.order).map((o) => {
        const rel = /^(\w+)\((\w+)\)(.*)$/.exec(o);
        const [col, ...mods] = rel ? [rel[2], ...rel[3].split(".").filter(Boolean)] : o.split(".");
        let ref = `${node.alias}.${q(col)}`;
        if (rel) {
          const e = node.embeds.find((x) => x.key === rel[1]);
          if (!e || e.many) throw new Fail(`order por relacionamento inválido: ${o}`);
          ref = `(select ${e.node.alias}.${q(col)} from public.${q(e.node.table)} ${e.node.alias} where ${join(node, e).join(" and ")})`;
        }
        return `${ref} ${mods.includes("desc") ? "desc" : "asc"}${mods.includes("nullsfirst") ? " nulls first" : mods.includes("nullslast") ? " nulls last" : ""}`;
      }).join(", ");
    }
    if (node.limit !== undefined) out += ` limit ${Number(node.limit)}`;
    if (node.offset) out += ` offset ${Number(node.offset)}`;
    return out;
  }
  function columns(node: Node): string {
    const list = [...node.cols];
    for (const e of node.embeds) {
      if (!e.node.cols.length && !e.node.embeds.length) continue;
      const sub = `select ${columns(e.node)} from public.${q(e.node.table)} ${e.node.alias} ${where(e.node, join(node, e))} ${tail(e.node)}`;
      list.push(e.many
        ? `coalesce((select json_agg(x) from (${sub}) x), '[]'::json) as ${q(e.key)}`
        : `(select row_to_json(x) from (${sub}) x) as ${q(e.key)}`);
    }
    return list.join(", ");
  }
  return { params, add, where, tail, columns };
}

const RESERVED = new Set(["select", "columns", "on_conflict"]);
/** Aplica os parâmetros da URL (filtros, ordem, limite) na árvore do select. */
function applyParams(root: Node, url: URL) {
  for (const [key, value] of url.searchParams) {
    if (RESERVED.has(key)) continue;
    const path = key.split(".");
    const last = path.pop()!;
    const node = at(root, path);
    if (last === "order") node.order = value;
    else if (last === "limit") node.limit = Number(value);
    else if (last === "offset") node.offset = Number(value);
    else node.filters.push([last, value]);
  }
}

async function rest(s: Schema, tx: Transaction, req: IncomingMessage, url: URL, body: unknown) {
  const table = url.pathname.split("/")[3];
  const method = req.method!;
  const prefer = String(req.headers.prefer ?? "");
  const single = String(req.headers.accept ?? "").includes("vnd.pgrst.object");
  const root = parseSelect(s, table, url.searchParams.get("select") ?? "*", { n: 0 });
  applyParams(root, url);
  const b = sqlBuilder(s);
  const from = `public.${q(table)}`;
  const wantsRows = method === "GET" || method === "HEAD" || prefer.includes("return=representation");
  let rows: unknown[] = [], total: number | undefined;

  if (method === "GET" || method === "HEAD") {
    root.limit = Math.min(root.limit ?? 1000, 1000);
    if (prefer.includes("count=")) {
      const c = sqlBuilder(s);
      const sql = `select count(*)::int n from ${from} ${root.alias} ${c.where(root)}`;
      total = (await tx.query<{ n: number }>(sql, c.params)).rows[0].n;
    }
    if (method === "GET") {
      const sql = `select coalesce(json_agg(r), '[]') data from (select ${b.columns(root)} from ${from} ${root.alias} ${b.where(root)} ${b.tail(root)}) r`;
      rows = (await tx.query<{ data: unknown[] }>(sql, b.params)).rows[0].data;
    }
  } else {
    let write: string;
    const known = (keys: string[]) => keys.map((k) => {
      if (!s.types.get(table)!.has(k)) throw new Fail(`Could not find the '${k}' column of '${table}'`, "PGRST204");
      return q(k);
    });
    if (method === "POST") {
      const list = [body].flat() as Record<string, unknown>[];
      if (!list.length) return { status: 201, body: wantsRows ? [] : undefined };
      const keys = url.searchParams.get("columns")?.split(",").map(unquote) ?? [...new Set(list.flatMap((r) => Object.keys(r)))];
      const cols = known(keys).join(",");
      write = `insert into ${from} (${cols}) select ${cols} from jsonb_populate_recordset(null::${from}, ${b.add(JSON.stringify(list), "jsonb")})`;
      const resolution = /resolution=(merge|ignore)-duplicates/.exec(prefer)?.[1];
      if (resolution) {
        const target = (url.searchParams.get("on_conflict")?.split(",") ?? s.pk.get(table)!).map(q).join(",");
        write += ` on conflict (${target}) ${resolution === "ignore" ? "do nothing" : `do update set ${known(keys).map((k) => `${k} = excluded.${k}`).join(",")}`}`;
      }
      write += " returning *";
    } else if (method === "PATCH") {
      const keys = known(Object.keys(body as object));
      const source = b.add(JSON.stringify(body), "jsonb");
      write = `update ${from} ${root.alias} set ${keys.map((k) => `${k} = p.${k}`).join(",")}
        from jsonb_populate_record(null::${from}, ${source}) p ${b.where(root)} returning ${root.alias}.*`;
    } else if (method === "DELETE") {
      write = `delete from ${from} ${root.alias} ${b.where(root)} returning *`;
    } else throw new Fail("método não suportado", "PGRST117", 405);
    if (wantsRows) {
      root.filters = []; root.order = undefined; root.limit = undefined;
      for (const e of root.embeds) e.inner = false;
      const sql = `with w as (${write}) select coalesce(json_agg(r), '[]') data from (select ${b.columns(root)} from w ${root.alias}) r`;
      rows = (await tx.query<{ data: unknown[] }>(sql, b.params)).rows[0].data;
    } else await tx.query(write, b.params);
  }

  const headers: Record<string, string> = {};
  if (total !== undefined) headers["content-range"] = `${rows.length ? `0-${rows.length - 1}` : "*"}/${total}`;
  if (single && wantsRows) {
    if (rows.length !== 1) throw new Fail("JSON object requested, multiple (or no) rows returned", "PGRST116", 406);
    return { status: 200, body: rows[0], headers };
  }
  return { status: method === "POST" ? 201 : wantsRows ? 200 : 204, body: method === "HEAD" || !wantsRows ? undefined : rows, headers };
}

async function rpc(tx: Transaction, name: string, args: Record<string, unknown>) {
  const meta = (await tx.query<{ names: string[] | null; types: string[]; set: boolean; kind: string }>(`select p.proargnames names,
    array(select format_type(t, null) from unnest(p.proargtypes) t) types, p.proretset set, t.typtype kind
    from pg_proc p join pg_type t on t.oid=p.prorettype join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`, [name])).rows[0];
  if (!meta) throw new Fail(`função inexistente: ${name}`, "PGRST202", 404);
  const values: unknown[] = [];
  const call = Object.entries(args).map(([k, v]) => {
    const type = meta.types[meta.names?.indexOf(k) ?? -1];
    if (!type) throw new Fail(`função ${name} sem o argumento ${k}`, "PGRST202", 404);
    if (v === null) return `${q(k)} => null`;
    values.push(typeof v !== "object" ? String(v) : type.startsWith("json") ? JSON.stringify(v) : `{${(v as string[]).map((x) => JSON.stringify(x)).join(",")}}`);
    return `${q(k)} => $${values.length}::text::${type}`;
  }).join(",");
  const fn = `public.${q(name)}(${call})`;
  if (meta.set || meta.kind === "c") {
    const rows = (await tx.query<{ data: unknown[] }>(`select coalesce(json_agg(r), '[]') data from ${fn} r`, values)).rows[0].data;
    return { status: 200, body: meta.set ? rows : rows[0] };
  }
  const value = (await tx.query<{ r: unknown }>(`select to_json(${fn}) r`, values)).rows[0].r;
  return { status: 200, body: value };
}

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

async function read(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString();
  try { return text ? JSON.parse(text) : undefined; } catch { return undefined; }
}

export type LogEntry = { method: string; path: string; status: number; message: string };

export async function fakeSupabase(pg: PGlite) {
  const schema = await loadSchema(pg);
  const errors: LogEntry[] = [];

  async function handle(req: IncomingMessage, url: URL, body: unknown): Promise<{ status: number; body?: unknown; headers?: Record<string, string> }> {
    const path = url.pathname;
    const token = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    let sub = "";
    try { sub = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub ?? ""; } catch { /* chave */ }

    if (path === "/auth/v1/user") return sub ? { status: 200, body: authUser } : { status: 401, body: { code: "no_authorization", msg: "sem sessão" } };
    // Só esta senha é recusada, para o roteiro conferir a tela de erro do login.
    if (path === "/auth/v1/token") return (body as { password?: string } | undefined)?.password === "senha-errada"
      ? { status: 400, body: { code: "invalid_credentials", error_code: "invalid_credentials", msg: "Invalid login credentials" } }
      : { status: 200, body: session() };
    if (path === "/auth/v1/logout") return { status: 204 };
    if (path.startsWith("/auth/v1/admin/users/")) return { status: 200, body: { ...authUser, id: path.split("/").pop() } };
    if (path.startsWith("/auth/")) return { status: 200, body: {} };

    if (path.startsWith("/storage/v1/")) {
      const rest = path.slice("/storage/v1".length);
      if (req.method === "GET") return { status: 200, body: PIXEL, headers: { "content-type": "image/png" } };
      if (rest.startsWith("/object/upload/sign/")) return { status: 200, body: { url: `${rest}?token=falso` } };
      if (rest.startsWith("/object/sign/")) {
        const paths = (body as { paths?: string[] })?.paths;
        return { status: 200, body: paths ? paths.map((p) => ({ path: p, signedURL: `${rest}/${p}?token=falso` })) : { signedURL: `${rest}?token=falso` } };
      }
      return { status: 200, body: req.method === "DELETE" ? [] : { Key: rest } };
    }

    if (path.startsWith("/rest/v1/")) {
      const role = token === SERVICE_KEY ? "service_role" : sub ? "authenticated" : "anon";
      return pg.transaction(async (tx) => {
        await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [sub]);
        await tx.exec(`set local role ${role}`);
        if (path.startsWith("/rest/v1/rpc/")) return rpc(tx, path.split("/")[4], (body ?? {}) as Record<string, unknown>);
        return rest(schema, tx, req, url, body);
      });
    }
    return { status: 404, body: { message: "rota não imitada" } };
  }

  async function respond(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, "http://local");
    const body = await read(req);
    let out;
    try {
      out = await handle(req, url, body);
    } catch (e) {
      const err = e as Fail;
      const status = err.status ?? (err.code === "23505" ? 409 : err.code === "42501" ? 403 : 400);
      // PGRST116 é o "nenhuma linha" esperado por quem usa .single().
      if (err.code !== "PGRST116") errors.push({ method: req.method!, path: decodeURIComponent(req.url!), status, message: `${err.code}: ${err.message}` });
      out = { status, body: { code: err.code, message: err.message, details: null, hint: null } };
    }
    const raw = Buffer.isBuffer(out.body);
    res.writeHead(out.status, {
      "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*",
      ...(out.body === undefined || raw ? {} : { "content-type": "application/json" }), ...out.headers,
    });
    res.end(out.body === undefined ? undefined : raw ? (out.body as Buffer) : JSON.stringify(out.body));
  }

  const server = createServer((req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" });
      return void res.end();
    }
    respond(req, res).catch((e) => { console.error(e); res.writeHead(500); res.end(); });
  });
  return { server, errors };
}
