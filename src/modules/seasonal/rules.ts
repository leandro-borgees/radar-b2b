/** Janelas de antecedência e prazos do roteiro. Puro. */
import { today as localDay } from "@/lib/format";
import { addDays } from "@/modules/radar/deadline";

/** Dias antes da data em que cada janela começa. */
export type Windows = { planning: number; qualification: number; campaign: number; followup: number };
export const DEFAULT_WINDOWS: Windows = { planning: 120, qualification: 90, campaign: 60, followup: 30 };
export const DELIVERY_BUFFER_DAYS = 7;

/**
 * A campanha começa na antecedência informada no calendário (`leadDays`, "começar a prospectar"); planejar e
 * qualificar vêm 60 e 30 dias antes dela. Se produção + folga de entrega não cabem no acompanhamento,
 * todas as janelas andam o excedente para trás.
 */
export function windowsFor(productionDays: number | null, leadDays: number = DEFAULT_WINDOWS.campaign, buffer = DELIVERY_BUFFER_DAYS): Windows {
  const base: Windows = { planning: leadDays + 60, qualification: leadDays + 30, campaign: leadDays,
    followup: Math.min(DEFAULT_WINDOWS.followup, leadDays) };
  const shift = productionDays === null ? 0 : Math.max(0, productionDays + buffer - base.followup);
  return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v + shift])) as Windows;
}

/** Quando cada passo vence: janela e ajuste em dias (negativo = depois da data). */
const WHEN: Record<string, keyof Windows | number> = {
  demanda: "planning", ofertas: "qualification", margem: "qualification", materiais: "campaign",
  aprovar: "campaign", campanha: "campaign", medir: "followup", encerrar: -14,
};

export const stepDue = (key: string, target: string, windows: Windows) => {
  const when = WHEN[key] ?? "campaign";
  return addDays(target, -(typeof when === "number" ? when : windows[when]));
};

export type StepState = "cancelado" | "suspenso" | "feito no prazo" | "feito com atraso" | "atrasado" | "aguardando etapa anterior" | "em andamento";

/** Estado e SLA de um passo, derivados do registro: o prazo (due_on) é o SLA. `steps` na ordem do roteiro. */
export function stepState(step: { position: number; due_on: string; done_at: string | null },
  steps: { position: number; done_at: string | null }[], planStatus: string, today: string, timezone = "America/Sao_Paulo"): StepState {
  // Dia no fuso da operação: feito às 22h do último dia ainda está no prazo.
  if (step.done_at) return localDay(timezone, new Date(step.done_at)) <= step.due_on ? "feito no prazo" : "feito com atraso";
  if (planStatus === "cancelled") return "cancelado";
  if (planStatus === "on_hold") return "suspenso";
  if (step.due_on < today) return "atrasado";
  return steps.some((s) => s.position < step.position && !s.done_at) ? "aguardando etapa anterior" : "em andamento";
}
