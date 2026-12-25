import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { loadFacts } from "./data";
import { suggest } from "./stats";

/** Registra sugestões como 'proposed' (nunca aplica). `db` com permissão de escrita; filtrado pela operação. */
export async function proposeChanges(db: SupabaseClient, ws: string, timezone: string, proposedBy: string) {
  const to = today(timezone);
  const facts = await loadFacts(db, ws, { from: `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`, to, timezone });
  const settings = await db.from("radar_settings").select("segments").eq("workspace_id", ws).maybeSingle();
  if (settings.error) throw new Error(settings.error.message);
  const known = await db.from("strategy_changes").select("area,after,status").eq("workspace_id", ws);
  if (known.error) throw new Error(known.error.message);
  // jsonb não preserva a ordem das chaves.
  const key = (area: unknown, after: unknown) => `${area}:${JSON.stringify(after, Object.keys((after ?? {}) as object).sort())}`;
  const seen = new Set((known.data ?? []).map((c) => key(c.area, c.after)));
  const fresh = suggest(facts, { segments: settings.data?.segments ?? [] }).filter((p) => !seen.has(key(p.area, p.after)));
  if (fresh.length) {
    const { error } = await db.from("strategy_changes").insert(fresh.map((p) => ({ workspace_id: ws, ...p, proposed_by: proposedBy })));
    if (error) throw new Error(error.message);
  }
  return { created: fresh.length, sample: facts.length };
}

const COLUMN: Record<string, string> = { icp: "segments", score_weights: "score_weights" };
const same = (a: unknown, b: unknown) => {
  const norm = (v: unknown): string => Array.isArray(v) ? `[${v.map(norm).join(",")}]` : v && typeof v === "object"
    ? `{${Object.keys(v).sort().map((k) => `${k}:${norm((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);
  return norm(a) === norm(b);
};

/** Aplica ou reverte. Só ICP e pesos do score alteram configuração; o resto é decisão registrada. */
export async function decideChange(db: SupabaseClient, ws: string, id: string, decision: "applied" | "rejected" | "reverted", userId: string) {
  const { data: change, error } = await db.from("strategy_changes").select("area,before,after,status").eq("workspace_id", ws).eq("id", id).maybeSingle();
  if (error || !change) throw new Error(error?.message ?? "Sugestão não encontrada.");
  if (change.status !== (decision === "reverted" ? "applied" : "proposed")) throw new Error("A sugestão não está nesta situação.");
  const column = COLUMN[change.area as string];
  const target = (decision === "reverted" ? change.before : change.after) as Record<string, unknown>;
  const expected = (decision === "reverted" ? change.after : change.before) as Record<string, unknown>;
  let automatic = false;
  if (decision !== "rejected" && column && target?.[column] !== undefined) {
    const current = await db.from("radar_settings").select(column).eq("workspace_id", ws).maybeSingle();
    if (current.error) throw new Error(current.error.message);
    const now = (current.data as Record<string, unknown> | null)?.[column];
    if (!current.data || !same(now, expected?.[column])) throw new Error("A configuração mudou desde o registro. Faça o ajuste manualmente ou gere outra sugestão.");
    const saved = await db.from("radar_settings").update({ [column]: target[column] }).eq("workspace_id", ws).select("workspace_id");
    if (saved.error || !saved.data?.length) throw new Error(saved.error?.message ?? "Sem permissão para alterar a configuração.");
    automatic = true;
  }
  const done = await db.from("strategy_changes").update({ status: decision, decided_by: userId, decided_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", id).select("id");
  if (done.error || !done.data?.length) throw new Error(done.error?.message ?? "Sem permissão para decidir.");
  return { automatic };
}
