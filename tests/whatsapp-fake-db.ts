/** Dublê em memória do cliente Supabase: só o que os testes do WhatsApp usam. */
type Row = Record<string, unknown>;

export function fakeDb(initial: Record<string, Row[]>, uniques: Record<string, string[][]>) {
  const tables: Record<string, Row[]> = structuredClone(initial);
  let seq = 0;

  function from(name: string) {
    const rows = () => (tables[name] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let op: "select" | "insert" | "upsert" | "update" | "delete" = "select";
    let values: Row = {};
    let mode: "many" | "single" | "maybe" = "many";
    let max = Infinity;
    let head = false;

    const conflicts = (candidate: Row) => (uniques[name] ?? []).some((cols) =>
      cols.every((c) => candidate[c] != null) && rows().some((r) => cols.every((c) => r[c] === candidate[c])));

    const run = () => {
      if (op === "insert" || op === "upsert") {
        const row: Row = { id: `${name}-${++seq}`, created_at: new Date().toISOString(), ...values };
        if (name === "sequences") Object.assign(row, { step: 0, status: "active", ...values });
        if (name === "conversations") Object.assign(row, { status: "open", opportunity_id: null, last_inbound_at: null, ...values });
        if (conflicts(row)) return { data: null, error: op === "upsert" ? null : { code: "23505", message: "duplicado" } };
        rows().push(row);
        return { data: null, error: null };
      }
      let found = rows().filter((r) => filters.every((f) => f(r)));
      if (op === "delete") tables[name] = rows().filter((r) => !found.includes(r));
      if (op === "update") for (const r of found) Object.assign(r, values);
      if (head) return { data: null, count: found.length, error: null };
      found = found.slice(0, max).map((r) => ({ ...r }));
      return { data: mode === "many" ? found : found[0] ?? null, error: null };
    };

    const like = (pattern: string) => new RegExp(`^${pattern.replace(/%/g, ".*")}$`);
    const query = {
      select: (_c?: string, o?: { head?: boolean }) => { head = !!o?.head; return query; },
      insert: (v: Row) => { op = "insert"; values = v; return query; },
      upsert: (v: Row) => { op = "upsert"; values = v; return query; },
      update: (v: Row) => { op = "update"; values = v; return query; },
      delete: () => { op = "delete"; return query; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return query; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return query; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return query; },
      like: (c: string, p: string) => { filters.push((r) => like(p).test(String(r[c] ?? ""))); return query; },
      gte: (c: string, v: string) => { filters.push((r) => String(r[c]) >= v); return query; },
      lt: (c: string, v: string) => { filters.push((r) => String(r[c]) < v); return query; },
      order: () => query,
      limit: (n: number) => { max = n; return query; },
      single: () => { mode = "single"; return query; },
      maybeSingle: () => { mode = "maybe"; return query; },
      then: <T>(resolve: (v: ReturnType<typeof run>) => T, reject?: (e: unknown) => T) =>
        Promise.resolve().then(run).then(resolve, reject),
    };
    return query;
  }
  return { tables, from, rpc: async () => ({ data: false, error: null }) };
}
