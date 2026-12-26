/** Editor sem código: campos do formulário <-> especificação. A conferência completa é no servidor. */
import type { ProcessSpec } from "./contract";

export const TEXTS = {
  name: "Nome", objective: "Objetivo", owner: "Responsável", frequency: "Frequência", volume: "Volume", inputs: "Entrada", outputs: "Saída",
  sla: "Prazo combinado (SLA)", cost: "Custo", rules: "Regras", dependencies: "Dependências", handoff: "Passagem para pessoa",
  doneWhen: "Quando está concluído", kpi: "Indicador (KPI)",
} as const;
export const DELEGATION = {
  recurring: "A tarefa se repete", documented: "Há procedimento definido", computer: "É executável no computador",
  detectable: "O erro é percebido antes do cliente", commitment: "Envolve compromisso, preço, dinheiro ou publicação",
} as const;
export const RISK = { low: "Baixo", medium: "Médio", high: "Alto" } as const;

export function processFromForm(form: FormData, previous: ProcessSpec): unknown {
  const text = (k: string) => String(form.get(k) ?? "").replace(/\r\n/g, "\n").trim();
  const number = (k: string) => (text(k) ? Number(text(k)) : undefined);
  const steps = [];
  for (let i = 0; i < Number(text("rows") || 0); i++) {
    const key = text(`key${i}`);
    if (!key) continue;
    const old = previous.steps.find((s) => s.key === key);
    const type = text(`type${i}`);
    const from = text(`from${i}`);
    steps.push({
      key, type, title: text(`title${i}`), action: type === "skill" ? text(`skill${i}`) : type === "agent" ? text(`action${i}`) : "",
      // Entrada de Skill: "campo: valor", um por linha.
      input: type === "skill" ? Object.fromEntries(text(`input${i}`).split("\n").filter((l) => l.includes(":"))
        .map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()])) : {},
      dependsOn: text(`deps${i}`).split(",").map((d) => d.trim()).filter(Boolean),
      deadlineHours: number(`deadline${i}`), optional: form.get(`optional${i}`) === "on",
      when: type === "gate" && from ? { from, field: text(`field${i}`), op: text(`op${i}`) || old?.when?.op || "gt0" } : undefined,
    });
  }
  return {
    ...Object.fromEntries(Object.keys(TEXTS).map((k) => [k, text(k)])),
    risk: text("risk"), autonomy: text("autonomy"), maxOpenRuns: number("maxOpenRuns") ?? 1,
    trigger: {
      type: text("trigger"), everyHours: number("everyHours"), every: text("every") || undefined, time: text("time") || undefined,
      weekday: number("weekday"), event: text("event") || undefined,
    },
    delegation: Object.fromEntries(Object.keys(DELEGATION).map((k) => [k, form.get(k) === "on"])),
    steps,
  };
}
