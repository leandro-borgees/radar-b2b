/** Janelas de antecedência e prazos do roteiro. Puro. */
import { addDays } from "@/modules/radar/deadline";

/** Dias antes da data em que cada janela começa. */
export type Windows = { planning: number; qualification: number; campaign: number; followup: number };
export const DEFAULT_WINDOWS: Windows = { planning: 120, qualification: 90, campaign: 60, followup: 30 };
export const DELIVERY_BUFFER_DAYS = 7;

/** Se produção + folga de entrega passa de 30 dias, todas as janelas andam o excedente para trás. */
export function windowsFor(productionDays: number | null, buffer = DELIVERY_BUFFER_DAYS): Windows {
  const shift = productionDays === null ? 0 : Math.max(0, productionDays + buffer - DEFAULT_WINDOWS.followup);
  return Object.fromEntries(Object.entries(DEFAULT_WINDOWS).map(([k, v]) => [k, v + shift])) as Windows;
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
