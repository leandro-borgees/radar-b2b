/** Janelas de antecedência e prazos do roteiro. Puro. */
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
