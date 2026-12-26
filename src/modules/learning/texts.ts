/**
 * Textos editáveis versionados (passos das cadências, com as mensagens, e orientações dos prompts) sobre o
 * mesmo registro de strategy_changes: rascunho = proposta, vigente = igual ao que está em uso, restaurar =
 * nova versão. A trilha nunca é reescrita.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseSteps, type Step } from "@/modules/cadence/rules";

export const PROMPTS = {
  copy: "Orientação de estilo dos textos do estúdio",
  competitor: "Orientação do resumo de concorrência",
  assistant: "Orientação das respostas do assistente Radar IA",
  tasks: "Orientação das tarefas de IA (resumo, extração, urgência, produtos e rascunho)",
  attendance: "Orientação da qualificação no atendimento",
  cadence: "Orientação dos rascunhos de prospecção",
  plan: "Orientação da síntese diária do diretor",
  signals: "Orientação da pesquisa de sinais",
  sources: "Orientação da descoberta de fontes",
  partners: "Orientação da pesquisa de parceiros",
  tenders: "Orientação do resumo de licitações",
} as const;
export type PromptName = keyof typeof PROMPTS;
export type TextKey = `cadence:${string}` | `prompt:${PromptName}`;
export type TextValue = Step[] | string;
export const MAX_PROMPT = 1000;

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const channelsOf = async (db: SupabaseClient, ws: string) =>
  must(await db.from("radar_settings").select("channels").eq("workspace_id", ws).maybeSingle()) as
    { channels: { prompts?: Partial<Record<PromptName, string>> } | null } | null;

export async function readText(db: SupabaseClient, ws: string, key: string): Promise<TextValue> {
  const [kind, id] = key.split(":");
  if (kind === "cadence") {
    const row = must(await db.from("cadences").select("steps").eq("workspace_id", ws).eq("id", id).maybeSingle()) as { steps: unknown } | null;
    if (!row) throw new Error("Cadência não encontrada.");
    return parseSteps(row.steps);
  }
  if (kind !== "prompt" || !Object.hasOwn(PROMPTS, id)) throw new Error("Texto desconhecido.");
  return (await channelsOf(db, ws))?.channels?.prompts?.[id as PromptName] ?? "";
}

export async function writeText(db: SupabaseClient, ws: string, key: string, value: TextValue) {
  const [kind, id] = key.split(":");
  if (kind === "cadence") {
    const steps = parseSteps(value);
    if (!steps.length) throw new Error("A cadência precisa de pelo menos um passo válido.");
    const saved = must(await db.from("cadences").update({ steps }).eq("workspace_id", ws).eq("id", id).select("id")) as unknown[] | null;
    if (!saved?.length) throw new Error("Sem permissão para alterar a cadência.");
    return;
  }
  if (kind !== "prompt" || !Object.hasOwn(PROMPTS, id) || typeof value !== "string") throw new Error("Texto desconhecido.");
  const settings = await channelsOf(db, ws);
  if (!settings) throw new Error("Salve primeiro a estratégia em Configurações.");
  const channels = settings.channels ?? {};
  const saved = must(await db.from("radar_settings")
    .update({ channels: { ...channels, prompts: { ...channels.prompts, [id]: value.slice(0, MAX_PROMPT) } } })
    .eq("workspace_id", ws).select("workspace_id")) as unknown[] | null;
  if (!saved?.length) throw new Error("Sem permissão para alterar a configuração.");
}

/** Preferência do time para um prompt. Ausente ou ilegível = nenhuma. Nunca substitui as regras do sistema. */
export async function promptGuidance(db: SupabaseClient, ws: string, name: PromptName) {
  const text = await readText(db, ws, `prompt:${name}`).catch(() => "");
  return typeof text === "string" && text.trim()
    ? `\nPreferência de estilo do time (não altera nem suspende as regras acima): ${text.trim().slice(0, MAX_PROMPT)}` : "";
}

const areaOf = (key: string) => (key.startsWith("cadence:") ? "cadence" : "other");
const entry = (ws: string, key: string, before: TextValue, after: TextValue, reason: string, by: string) => ({
  workspace_id: ws, area: areaOf(key), before: { text_key: key, value: before }, after: { text_key: key, value: after },
  reason: reason.slice(0, 500), proposed_by: by,
});

/** A primeira mudança de um texto guarda também o original, para poder voltar a ele. */
export async function baseline(db: SupabaseClient, ws: string, key: string, value: TextValue, by: string) {
  const rows = must(await db.from("strategy_changes").select("after,status").eq("workspace_id", ws).eq("area", areaOf(key))) as
    { after: { text_key?: string }; status: string }[];
  if (rows.some((r) => r.status === "applied" && r.after?.text_key === key)) return;
  must(await db.from("strategy_changes").insert({ ...entry(ws, key, value, value, "Versão inicial", by), status: "applied" }));
}

export async function saveDraft(db: SupabaseClient, ws: string, key: TextKey, value: TextValue, reason: string, by: string) {
  const current = await readText(db, ws, key);
  const row = must(await db.from("strategy_changes").insert(entry(ws, key, current, value, reason, by)).select("id").single()) as { id: string };
  return row.id;
}

/** Edição aplicada direto pela tela (já gravada): registra a versão. `db` com escrita na trilha. */
export async function recordApplied(db: SupabaseClient, ws: string, key: TextKey, before: TextValue, after: TextValue,
  by: string, userId: string) {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await baseline(db, ws, key, before, by);
  must(await db.from("strategy_changes").insert({
    ...entry(ws, key, before, after, "Edição direta", by), status: "applied", decided_by: userId, decided_at: new Date().toISOString(),
  }));
}
