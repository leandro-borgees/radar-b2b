/** Cenários do simulador: guardam as premissas digitadas, nunca o resultado (que é recalculado). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { toCents } from "@/lib/format";
import { reverseSimulate, SCENARIO_LABEL } from "@/modules/learning/stats";
import { missingTable } from "./sales";

export const SCENARIO_KINDS = { weekly: "Atual e proposto, por semana", goal: "Meta restante" } as const;
export type ScenarioKind = keyof typeof SCENARIO_KINDS;
export const GOAL_FIELDS = {
  falta: "Meta restante (R$)", ticket: "Ticket médio (R$)", lead: "Lead para proposta (%)", pedido: "Proposta para pedido (%)", dias: "Dias úteis restantes",
} as const;

const WEEKLY = Object.keys(SCENARIO_LABEL).flatMap((k) => [k, `novo_${k}`]);
export type Inputs = Record<string, string>;

/** Só os campos do próprio simulador, como texto curto. */
export function cleanInputs(kind: ScenarioKind, values: Record<string, unknown>): Inputs {
  const keys: string[] = kind === "goal" ? Object.keys(GOAL_FIELDS) : WEEKLY;
  return Object.fromEntries(keys.flatMap((k) => {
    const v = values[k];
    const t = typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, 20) : "";
    return t && /^[\d.,]+$/.test(t) ? [[k, t]] : [];
  }));
}

export function goalPlan(i: Inputs) {
  const cents = (v?: string) => (v ? toCents(v) : null);
  const bps = (v?: string) => (v ? Math.round(Number(v.replace(",", ".")) * 100) : null);
  return reverseSimulate({ gapCents: cents(i.falta) ?? Number.NaN, ticketCents: cents(i.ticket), proposalToOrderBps: bps(i.pedido),
    leadToProposalBps: bps(i.lead), businessDays: i.dias ? Number(i.dias) : Number.NaN });
}

export type SavedScenario = { id: string; name: string; kind: ScenarioKind; inputs: Inputs; from_history: boolean; created_at: string };

/** `null` = migração 0045 ainda não aplicada. */
export async function listScenarios(db: SupabaseClient, ws: string): Promise<SavedScenario[] | null> {
  const { data, error } = await db.from("simulator_scenarios").select("id,name,kind,inputs,from_history,created_at")
    .eq("workspace_id", ws).order("created_at", { ascending: false }).limit(50);
  if (error) {
    if (missingTable(error)) return null;
    throw new Error(error.message);
  }
  return data as SavedScenario[];
}

export async function saveScenario(db: SupabaseClient, ws: string, o: { name: string; kind: ScenarioKind; values: Record<string, unknown>; fromHistory: boolean }) {
  const name = o.name.trim().slice(0, 80), inputs = cleanInputs(o.kind, o.values);
  if (!Object.hasOwn(SCENARIO_KINDS, o.kind)) throw new Error("Tipo de cenário inválido.");
  if (name.length < 2) throw new Error("Dê um nome ao cenário.");
  if (!Object.keys(inputs).length) throw new Error("Preencha as premissas e simule antes de salvar.");
  const { data, error } = await db.from("simulator_scenarios")
    .insert({ workspace_id: ws, name, kind: o.kind, inputs, from_history: o.fromHistory }).select("id").single();
  if (error) throw new Error(missingTable(error) ? "Aplique a migração 0045 para salvar cenários." : error.message);
  return data.id as string;
}
