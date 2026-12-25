import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { normalize, type Row, type RowError } from "./mapping";

type Account = {
  id?: string; partner_id: string | null; company_name: string; document: string | null; domain: string | null;
  aliases: string[]; rules: string | null; active: boolean;
};

const namesOf = (a: Account) => [a.company_name, ...a.aliases].map(normalize).filter(Boolean);
const conflict = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() !== b.toLowerCase();

/**
 * Mesma conta: documento, domínio ou nome em comum, sem documento nem domínio divergentes.
 * Na dúvida cria outra entrada: proteger duas vezes não faz mal, perder um identificador faz.
 */
function sameAccount(a: Account, b: Account) {
  if (conflict(a.document, b.document) || conflict(a.domain, b.domain)) return false;
  if (a.document && a.document === b.document) return true;
  if (a.domain && a.domain.toLowerCase() === b.domain?.toLowerCase()) return true;
  const names = namesOf(b);
  return namesOf(a).some((n) => names.includes(n));
}

/** Une sem sobrescrever nem mexer em active. Nomes comparados como o banco compara (sem caixa). */
function merge(old: Account, next: Account): Account | null {
  const seen = new Set([old.company_name, ...old.aliases].map((s) => s.toLowerCase()));
  const aliases = [...old.aliases];
  for (const n of [next.company_name, ...next.aliases]) {
    if (!seen.has(n.toLowerCase())) { seen.add(n.toLowerCase()); aliases.push(n); }
  }
  const merged = {
    ...old, aliases, document: old.document ?? next.document, domain: old.domain ?? next.domain,
    rules: old.rules ?? next.rules, partner_id: old.partner_id ?? next.partner_id,
  };
  return JSON.stringify(merged) === JSON.stringify(old) ? null : merged;
}

/** Grava a carteira protegida. Nunca toca em companies: não cria nada para prospectar. */
export async function importProtected(db: SupabaseClient, ws: string, rows: Row[], partnerId: string | null) {
  const existing = await fetchAll<Account>((a, b) => db.from("protected_accounts")
    .select("id,partner_id,company_name,document,domain,aliases,rules,active").eq("workspace_id", ws).order("id").range(a, b));
  const errors: RowError[] = [];
  const created: (Account & { lines: number[] })[] = [];
  let ok = 0, duplicates = 0;
  for (const r of rows) {
    const next: Account = {
      partner_id: partnerId, company_name: r.company!, document: r.document ?? null, domain: r.domain ?? null,
      aliases: r.aliases ?? [], rules: r.rules ?? null, active: true,
    };
    const pending = created.find((c) => sameAccount(c, next));
    if (pending) {
      Object.assign(pending, merge(pending, next));
      pending.lines.push(r.line);
      duplicates++;
      continue;
    }
    const found = existing.find((e) => sameAccount(e, next));
    if (!found) { created.push({ ...next, lines: [r.line] }); continue; }
    const merged = merge(found, next);
    if (merged) {
      const { id, ...patch } = merged;
      const { data, error } = await db.from("protected_accounts").update(patch).eq("workspace_id", ws).eq("id", id!).select("id");
      if (error || !data?.length) {
        errors.push({ line: r.line, message: `NÃO atualizada: ${error?.message ?? "sem permissão"}`.slice(0, 200) });
        continue;
      }
      Object.assign(found, merged);
    }
    // Erro persistente: o lote fica "failed" e o mesmo arquivo pode ser reenviado após reativar.
    if (!found.active) errors.push({ line: r.line, message: `NÃO protegida: a conta "${found.company_name}" está com a proteção desativada` });
    else duplicates++;
  }
  for (const part of chunks(created)) {
    const { error } = await db.from("protected_accounts").insert(part.map((c) => ({
      workspace_id: ws, partner_id: c.partner_id, company_name: c.company_name, document: c.document,
      domain: c.domain, aliases: c.aliases, rules: c.rules,
    })));
    if (error) {
      for (const c of part) for (const line of c.lines) errors.push({ line, message: `NÃO protegida: ${error.message}`.slice(0, 200) });
    } else ok += part.length;
  }
  return { ok, duplicates, errors };
}
