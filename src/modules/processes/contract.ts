/** Contrato dos processos: validação, ordem das etapas, delegabilidade e métricas. Sem banco. */
import { z } from "zod";

export const AUTONOMY = { off: "Desligado", suggest: "Sugestão", approval: "Com aprovação", auto_limited: "Automático limitado" } as const;
export type ProcessAutonomy = keyof typeof AUTONOMY;
export const STEP_TYPE = { agent: "Agente", skill: "Skill", approval: "Aprovação", gate: "Condição", human: "Tarefa de pessoa" } as const;
export const EVENTS = {
  "lead.novo": "Lead novo no funil", "sinal.novo": "Sinal novo detectado", "lead.qualificado": "Lead qualificado",
  "proposta.publicada": "Proposta publicada", "pedido.ganho": "Pedido ganho", "reuniao.nova": "Reunião registrada",
} as const;
export type ProcessEvent = keyof typeof EVENTS;
export const EVERY = { daily: "Todo dia", weekly: "Toda semana" } as const;
export const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"] as const;
export const TIMEZONE = "America/Sao_Paulo";

const localParts = (date: Date, timeZone: string) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).formatToParts(date).map((p) => [p.type, p.value]));
/** Instante de um dia e hora no fuso da agenda. */
function instant(day: string, time: string, zone: string) {
  const guess = Date.parse(`${day}T${time}:00Z`);
  const p = localParts(new Date(guess), zone);
  return new Date(2 * guess - Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`));
}
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Agenda diária ou semanal: a última hora marcada até agora, a próxima e a chave do disparo. A chave é o
 * dia local, então mudar a hora ou publicar de novo não roda duas vezes no mesmo dia.
 */
export function occurrence(t: { every: keyof typeof EVERY; time: string; weekday?: number }, now: Date, zone = TIMEZONE) {
  const p = localParts(now, zone);
  const onDay = (day: string) => t.every === "daily" || new Date(`${day}T00:00:00Z`).getUTCDay() === t.weekday;
  let day = `${p.year}-${p.month}-${p.day}`;
  while (!onDay(day) || instant(day, t.time, zone) > now) day = shift(day, -1);
  let next = shift(day, 1);
  while (!onDay(next)) next = shift(next, 1);
  return { last: instant(day, t.time, zone), next: instant(next, t.time, zone), slot: `${t.every === "daily" ? "diario" : "semanal"}:${day}` };
}
export const TRIGGER_TYPE = { manual: "Pedido manual", schedule: "Agenda", event: "Evento" } as const;
export const OPERATORS = { gt0: "tem resultado (maior que zero)", eq0: "não tem resultado (zero ou vazio)" } as const;

const key = z.string().regex(/^[a-z0-9_-]{1,30}$/, "use letras minúsculas, números, - ou _");
const text = (max: number) => z.string().trim().max(max).default("");

export const stepSchema = z.object({
  key, title: z.string().trim().min(3).max(120),
  type: z.enum(["agent", "skill", "approval", "gate", "human"]),
  /** agent: "agente:tipo" do executor existente. skill: identificador da Skill. */
  action: text(80),
  input: z.record(z.string(), z.string().max(2000)).default({}),
  dependsOn: z.array(key).max(10).default([]),
  deadlineHours: z.number().int().min(1).max(720).optional(),
  optional: z.boolean().default(false),
  when: z.object({ from: key, field: z.string().regex(/^[a-zA-Z0-9_.]{1,40}$/), op: z.enum(["gt0", "eq0"]) }).optional(),
});
export type Step = z.infer<typeof stepSchema>;

export const delegationSchema = z.object({
  recurring: z.boolean(), documented: z.boolean(), computer: z.boolean(), detectable: z.boolean(),
  /** Envolve compromisso com cliente, preço, dinheiro ou publicação. */
  commitment: z.boolean(),
});
export type Delegation = z.infer<typeof delegationSchema>;

export const specSchema = z.object({
  name: z.string().trim().min(3).max(100),
  objective: z.string().trim().min(3).max(500),
  owner: text(100), frequency: text(100), volume: text(100), inputs: text(500), outputs: text(500),
  sla: text(100), cost: text(200), rules: text(2000), dependencies: text(500), handoff: text(500),
  doneWhen: text(500), kpi: text(300),
  risk: z.enum(["low", "medium", "high"]),
  autonomy: z.enum(["off", "suggest", "approval", "auto_limited"]),
  trigger: z.object({
    type: z.enum(["manual", "schedule", "event"]),
    everyHours: z.number().int().min(1).max(720).optional(),
    every: z.enum(["daily", "weekly"]).optional(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "hora no formato HH:MM").optional(),
    weekday: z.number().int().min(0).max(6).optional(),
    event: z.enum(Object.keys(EVENTS) as [ProcessEvent, ...ProcessEvent[]]).optional(),
  }),
  maxOpenRuns: z.number().int().min(1).max(5).default(1),
  delegation: delegationSchema,
  steps: z.array(stepSchema).min(1).max(20),
});
export type ProcessSpec = z.infer<typeof specSchema>;

const RANK: Record<ProcessAutonomy, number> = { off: 0, suggest: 1, approval: 2, auto_limited: 3 };

/** Teto de autonomia recomendado. Determinístico: quanto maior o risco, mais pessoas no caminho. */
export function delegability(d: Delegation, risk: ProcessSpec["risk"]): { max: ProcessAutonomy; reason: string } {
  if (!d.computer) return { max: "off", reason: "Não é executável no computador: não delegar." };
  if (!d.documented) return { max: "suggest", reason: "Sem procedimento definido: só sugestão." };
  if (!d.detectable) return { max: "suggest", reason: "Erro não é detectável antes do cliente: só sugestão." };
  if (d.commitment || risk === "high") return { max: "approval", reason: "Responsabilidade comercial ou risco alto: exige aprovação." };
  if (!d.recurring || risk === "medium") return { max: "approval", reason: "Tarefa pouco repetida ou de risco médio: exige aprovação." };
  return { max: "auto_limited", reason: "Recorrente, documentada, verificável e de baixo risco." };
}

/** Ordem em que as etapas podem ser criadas (dependências primeiro). Lança se houver ciclo. */
export function topological(steps: Step[]): Step[] {
  const byKey = new Map(steps.map((s) => [s.key, s]));
  const done = new Set<string>(), visiting = new Set<string>(), out: Step[] = [];
  const visit = (s: Step) => {
    if (done.has(s.key)) return;
    if (visiting.has(s.key)) throw new Error(`Dependência circular na etapa "${s.key}".`);
    visiting.add(s.key);
    for (const d of s.dependsOn) {
      const parent = byKey.get(d);
      if (!parent) throw new Error(`A etapa "${s.key}" depende de "${d}", que não existe.`);
      visit(parent);
    }
    done.add(s.key);
    out.push(s);
  };
  steps.forEach(visit);
  return out;
}

/** Todas as etapas anteriores (diretas e indiretas). */
export function ancestors(steps: Step[], step: Step): Step[] {
  const byKey = new Map(steps.map((s) => [s.key, s]));
  const seen = new Map<string, Step>();
  const walk = (s: Step) => s.dependsOn.forEach((d) => {
    const parent = byKey.get(d);
    if (parent && !seen.has(d)) { seen.set(d, parent); walk(parent); }
  });
  walk(step);
  return [...seen.values()];
}

export type Known = {
  /** Executores que um processo pode chamar, por "agente:tipo". */
  actions: Set<string>;
  /** Skills publicadas: autonomia e conferência da entrada. */
  skills: Map<string, { autonomy: string; check(input: unknown): string | null }>;
};

/** Valida o formato e tudo o que precisa valer para publicar. */
export function validateSpec(value: unknown, known: Known): ProcessSpec {
  const parsed = specSchema.safeParse(value);
  if (!parsed.success) throw new Error(`Processo inválido: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const spec = parsed.data;
  if (new Set(spec.steps.map((s) => s.key)).size !== spec.steps.length) throw new Error("Há etapas com o mesmo identificador.");
  topological(spec.steps);
  const max = delegability(spec.delegation, spec.risk);
  if (RANK[spec.autonomy] > RANK[max.max]) throw new Error(`Autonomia acima do permitido (${AUTONOMY[max.max]}). ${max.reason}`);
  if (spec.trigger.type === "schedule") {
    const t = spec.trigger;
    if (!t.every && !t.everyHours) throw new Error("Informe a agenda: todo dia ou toda semana com hora, ou de quantas em quantas horas.");
    if (t.every && !t.time) throw new Error("Informe a hora da agenda (horário da operação).");
    if (t.every === "weekly" && t.weekday === undefined) throw new Error("Informe o dia da semana da agenda.");
  }
  if (spec.trigger.type === "event" && !spec.trigger.event) throw new Error("Escolha o evento que dispara o processo.");
  // Condição falsa pula tudo o que vem depois dela: juntar com outro ramo deixaria a junção sem rodar.
  for (const gate of spec.steps.filter((s) => s.type === "gate")) {
    const after = new Set(spec.steps.filter((s) => ancestors(spec.steps, s).some((a) => a.key === gate.key)).map((s) => s.key));
    const join = spec.steps.find((s) => after.has(s.key) && s.dependsOn.some((d) => d !== gate.key && !after.has(d)));
    if (join) throw new Error(`Etapa "${join.key}": não junte o caminho de uma condição com outro ramo.`);
  }
  for (const step of spec.steps) {
    if (step.type === "agent" && !known.actions.has(step.action)) throw new Error(`Etapa "${step.key}": ação não permitida.`);
    if (step.type === "skill") {
      const skill = known.skills.get(step.action);
      if (!skill) throw new Error(`Etapa "${step.key}": Skill não publicada ou suspensa.`);
      if (skill.autonomy === "off") throw new Error(`Etapa "${step.key}": Skill desligada.`);
      const problem = skill.check(step.input);
      if (problem) throw new Error(`Etapa "${step.key}": ${problem}`);
      if (skill.autonomy === "approval") {
        const next = spec.steps.filter((s) => s.dependsOn.includes(step.key));
        if (!next.length || next.some((s) => s.type !== "approval")) {
          throw new Error(`Etapa "${step.key}": esta Skill exige aprovação; as etapas seguintes a ela precisam ser de aprovação.`);
        }
      }
    }
    if (step.type === "gate") {
      if (!step.when || !step.dependsOn.includes(step.when.from)) throw new Error(`Etapa "${step.key}": a condição precisa de uma etapa anterior em "depende de".`);
    }
  }
  return spec;
}

export type RunStatus = "running" | "done" | "failed" | "waiting" | "cancelled";
export const RUN_STATUS: Record<RunStatus, string> = {
  running: "Em andamento", done: "Concluída", failed: "Com falha", waiting: "Aguardando pessoa", cancelled: "Cancelada",
};

export type RunTask = { status: string; input?: { optional?: boolean } };
/** A situação da execução vem das tarefas: não há segunda máquina de estados. */
export function runStatus(root: string | null, steps: RunTask[]): RunStatus {
  if (root === "cancelled") return "cancelled";
  // Etapa marcada como opcional não derruba a execução quando falha.
  steps = steps.filter((t) => !(t.input?.optional && t.status === "failed"));
  const has = (...s: string[]) => steps.some((t) => s.includes(t.status));
  if (has("failed", "rejected")) return "failed";
  if (root === "failed") return "failed";
  if (has("waiting_approval", "waiting_human")) return "waiting";
  if (has("cancelled")) return "cancelled";
  if (!steps.length && root !== "done") return "running";
  if (has("queued", "running")) return "running";
  return "done";
}

export type RunFacts = { status: RunStatus; dryRun: boolean; ms: number; costMicros: number; interventions: number; reworked: boolean; costUnknown?: boolean };
export type Baseline = { manualMinutes: number | null; interventionMinutes: number | null; hourlyCostCents: number | null };

/** Só execuções reais. Sem referência manual informada, a economia fica em branco (nunca zero inventado). */
export function metrics(runs: RunFacts[], base: Baseline) {
  const real = runs.filter((r) => !r.dryRun);
  const done = real.filter((r) => r.status === "done");
  const interventions = real.reduce((t, r) => t + r.interventions, 0);
  const average = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
  let savedMinutes: number | null = null, avoidedCents: number | null = null;
  if (base.manualMinutes !== null && base.interventionMinutes !== null && done.length) {
    savedMinutes = done.length * base.manualMinutes - interventions * base.interventionMinutes;
    if (base.hourlyCostCents !== null) avoidedCents = Math.round((savedMinutes / 60) * base.hourlyCostCents);
  }
  return {
    runs: real.length, done: done.length, failed: real.filter((r) => r.status === "failed").length,
    reworked: real.filter((r) => r.reworked).length, interventions,
    averageSeconds: average(done.map((r) => r.ms / 1000)),
    aiCostMicros: real.reduce((t, r) => t + r.costMicros, 0),
    /** Média só das execuções com custo conhecido; null = não informado. */
    costPerRunMicros: average(done.filter((r) => !r.costUnknown).map((r) => r.costMicros)),
    costKnownRuns: done.filter((r) => !r.costUnknown).length,
    savedMinutes, avoidedCents,
  };
}

/** Sugestões de melhoria a partir dos números (texto fixo, sem IA). */
export function suggestions(m: ReturnType<typeof metrics>, hasBaseline: boolean): string[] {
  const out: string[] = [];
  if (!hasBaseline) out.push("Informe o tempo manual de referência para estimar a produtividade.");
  if (m.runs >= 3 && m.failed / m.runs > 0.2) out.push("Mais de 20% das execuções falharam: revise as etapas antes de aumentar a autonomia.");
  if (m.runs >= 3 && m.interventions / m.runs > 1) out.push("Mais de uma intervenção por execução: veja se alguma aprovação pode virar regra verificável.");
  if (m.savedMinutes !== null && m.savedMinutes <= 0) out.push("As intervenções consomem o tempo que seria poupado.");
  return out;
}
