import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { fetchAll } from "@/modules/reports/fetch";
import { classOf, rescoreLines, type Line } from "@/modules/scoring/score";
import { loadFacts } from "./data";
import { MIN_SAMPLE, suggest, wilson } from "./stats";
import { baseline, readText, writeText, type TextValue } from "./texts";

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
  const textKey = target?.text_key;
  if (decision !== "rejected" && typeof textKey === "string") {
    const now = await readText(db, ws, textKey);
    if (!same(now, expected?.value)) throw new Error("O texto mudou desde o registro. Gere um novo rascunho.");
    if (decision === "applied") await baseline(db, ws, textKey, now, "sistema");
    await writeText(db, ws, textKey, target.value as TextValue);
    automatic = true;
  }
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

/**
 * Versões de regras e pesos. Não há tabela própria: cada linha de strategy_changes já aplicada é uma versão
 * (rascunho = proposta; vigente = igual à configuração atual; substituída = aplicada e trocada depois).
 * Textos (ver ./texts) são agrupados pela chave do texto; `current` traz o valor em uso de cada chave.
 */
const textKeyOf = (c: { after: unknown }) => {
  const k = (c.after as { text_key?: unknown } | null)?.text_key;
  return typeof k === "string" ? k : null;
};
const groupOf = (c: ChangeRow) => textKeyOf(c) ?? (COLUMN[c.area] ? c.area : null);
export type ChangeRow = { id: string; area: string; before: unknown; after: unknown; status: string; created_at: string };
export type Version = ChangeRow & { number: number; state: "rascunho" | "vigente" | "substituída" | "revertida" | "recusada" };

export function versions(changes: ChangeRow[], current: Record<string, unknown>): Version[] {
  const counter = new Map<string, number>(), live = new Set<string>();
  const sorted = [...changes].filter(groupOf).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const numbered = sorted.map((c) => {
    const g = groupOf(c)!;
    counter.set(g, (counter.get(g) ?? 0) + 1);
    return { ...c, number: counter.get(g)! };
  });
  // Do mais novo para o mais antigo: só uma versão por área pode ser a vigente.
  return numbered.reverse().map((c): Version => {
    const g = groupOf(c)!, textKey = textKeyOf(c), column = textKey ? "value" : COLUMN[c.area];
    let state: Version["state"] = c.status === "proposed" ? "rascunho" : c.status === "rejected" ? "recusada"
      : c.status === "reverted" ? "revertida" : "substituída";
    if (c.status === "applied" && !live.has(g) && same((c.after as Record<string, unknown>)?.[column], current[textKey ?? column])) {
      state = "vigente";
      live.add(g);
    }
    return { ...c, state };
  });
}

/** Volta a configuração de uma versão antiga criando uma nova versão: a trilha nunca é reescrita. */
export async function restoreVersion(db: SupabaseClient, ws: string, id: string, userId: string, by: string) {
  const found = await db.from("strategy_changes").select("area,after,status,created_at").eq("workspace_id", ws).eq("id", id).maybeSingle();
  const old = found.data;
  if (!old || !["applied", "reverted"].includes(old.status as string)) throw new Error(found.error?.message ?? "Só versões que já vigoraram podem ser restauradas.");
  const textKey = textKeyOf(old);
  if (textKey) {
    const value = (old.after as { value: unknown }).value, inUse = await readText(db, ws, textKey);
    if (same(inUse, value)) throw new Error("Essa versão já é a que está em uso.");
    return applyNew(db, ws, userId, {
      area: old.area, before: { text_key: textKey, value: inUse }, after: { text_key: textKey, value },
      reason: `Restaurar a versão registrada em ${new Date(old.created_at as string).toISOString().slice(0, 10)}`, proposed_by: by,
    });
  }
  const column = COLUMN[old.area as string];
  const target = (old.after as Record<string, unknown> | null)?.[column ?? ""];
  if (!column || target === undefined) throw new Error("Esta mudança não altera configuração.");
  const current = await db.from("radar_settings").select(column).eq("workspace_id", ws).maybeSingle();
  const now = (current.data as Record<string, unknown> | null)?.[column];
  if (current.error || !current.data) throw new Error(current.error?.message ?? "Estratégia não configurada.");
  if (same(now, target)) throw new Error("Essa versão já é a configuração atual.");
  return applyNew(db, ws, userId, {
    area: old.area, before: { [column]: now }, after: { [column]: target },
    reason: `Restaurar a versão registrada em ${new Date(old.created_at as string).toISOString().slice(0, 10)}`, proposed_by: by,
  });
}

async function applyNew(db: SupabaseClient, ws: string, userId: string, row: Record<string, unknown>) {
  const created = await db.from("strategy_changes").insert({ workspace_id: ws, ...row }).select("id").single();
  if (created.error) throw new Error(created.error.message);
  await decideChange(db, ws, created.data.id as string, "applied", userId);
  return created.data.id as string;
}

/**
 * Simulação offline de pesos sobre o histórico pontuado: quantas mudariam de classe e a taxa de ganho
 * por classe nas já decididas. Não grava nada e não é previsão.
 */
export async function simulateWeights(db: SupabaseClient, ws: string, proposed: Record<string, unknown>) {
  const rows = await fetchAll<{ score_class: string | null; score_detail: { lines?: Line[] } | null; won_at: string | null; loss_reason: string | null }>(
    (a, b) => db.from("opportunities").select("score_class,score_detail,won_at,loss_reason").eq("workspace_id", ws).order("id").range(a, b));
  const scored = rows.flatMap((r) => {
    const score = r.score_class && r.score_detail?.lines?.length ? rescoreLines(r.score_detail.lines, proposed) : null;
    return score === null ? [] : [{ now: r.score_class!, next: classOf(score), won: !!r.won_at, decided: !!r.won_at || !!r.loss_reason }];
  });
  const rate = (list: typeof scored) => {
    const decided = list.filter((x) => x.decided), won = decided.filter((x) => x.won).length;
    return { n: decided.length, won, interval: wilson(won, decided.length), insufficient: decided.length < MIN_SAMPLE };
  };
  return {
    sample: scored.length, ignored: rows.length - scored.length, changed: scored.filter((x) => x.now !== x.next).length,
    classes: (["A", "B", "C"] as const).map((k) => {
      const current = scored.filter((x) => x.now === k), next = scored.filter((x) => x.next === k);
      return { class: k, current: current.length, proposed: next.length, currentRate: rate(current), proposedRate: rate(next) };
    }),
  };
}
