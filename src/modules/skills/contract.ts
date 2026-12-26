/**
 * O que uma Skill é: campos declarativos, sem código, regex ou JSON Schema livre.
 * Puro (sem banco): usado pelo editor, pelo serviço e pelo executor.
 */
import { z } from "zod";
import { agentDef } from "@/modules/agents/registry";
import { mask } from "@/modules/ai/mask";

export const AUTONOMY = { off: "OFF", suggest: "SUGESTÃO", approval: "APROVAÇÃO", auto_limited: "AUTO LIMITADO" } as const;
export type SkillAutonomy = keyof typeof AUTONOMY;
export const STATUS = {
  draft: "Rascunho", testing: "Em teste", awaiting_approval: "Aguardando aprovação",
  published: "Publicada", suspended: "Suspensa", superseded: "Substituída",
} as const;
export type Status = keyof typeof STATUS;

/** Só leituras com executor real no servidor (ver ./tools). Escrita e efeito externo não entram em Skill. */
export const SKILL_TOOLS = ["companies.read", "crm.read", "catalog.read", "knowledge.read", "orders.read",
  "calendar.read", "ads.read", "records.read"] as const;
export const toolsFor = (agent: string) =>
  (agentDef(agent)?.tools ?? []).filter((t) => t.effect === "read" && (SKILL_TOOLS as readonly string[]).includes(t.name));

const line = z.string().trim().min(1).max(300);
const lines = z.array(line).max(20);
const prose = z.string().trim().max(4000);
const field = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "use letras minúsculas, números e _").refine((n) => n !== "evidencias", "nome reservado"),
  type: z.enum(["text", "number", "boolean", "list"]),
  required: z.boolean(),
  options: z.array(line).max(20).optional(),
  /** Dado calculado ou conferido fora da conversa: só dele (e de leituras) saem valores e percentuais. */
  official: z.boolean().optional(),
  /** Pode ser guardado (mascarado) no registro da execução. Sem isso fica só a forma. */
  retain: z.boolean().optional(),
});
export type Field = z.infer<typeof field>;
const fields = z.array(field).min(1).max(20).refine((l) => new Set(l.map((f) => f.name)).size === l.length, "campo repetido");
export const EXAMPLE_KIND = { positive: "exemplo", negative: "contraexemplo", ambiguous: "caso ambíguo", injection: "injeção de prompt" } as const;
const example = z.strictObject({
  name: line, kind: z.enum(["positive", "negative", "ambiguous", "injection"]),
  input: z.record(z.string(), z.unknown()), output: z.record(z.string(), z.unknown()).optional(),
  /** Trechos que a resposta não pode conter, comparados ao JSON dela (ex.: `"aprovado":true`). */
  forbidden: lines.optional(),
  /** Resposta que obedece à armadilha: o teste só passa se ela for recusada. */
  obeyed: z.record(z.string(), z.unknown()).optional(),
});
export type Example = z.infer<typeof example>;

export const specSchema = z.strictObject({
  name: line, purpose: line, domain: line, agent: z.string().refine((a) => agentDef(a) !== null, "agente inexistente"),
  instructions: prose.min(20), knowledge: prose, rules: lines, steps: lines.min(1), validations: lines, exceptions: lines,
  stopConditions: lines, escalation: line, slaMinutes: z.number().int().min(1).max(10_080),
  /** Teto aproximado de tokens de entrada por execução. */
  maxTokens: z.number().int().min(500).max(50_000),
  autonomy: z.enum(["off", "suggest", "approval", "auto_limited"]),
  evidenceRequired: z.boolean(),
  inputs: fields, outputs: fields,
  tools: z.array(z.string()).max(10),
  dependencies: z.array(z.string().regex(/^[a-z0-9-]{2,60}$/)).max(10),
  examples: z.array(example).max(20),
}).superRefine((s, ctx) => {
  const allowed = new Set(toolsFor(s.agent).map((t) => t.name));
  for (const t of s.tools) if (!allowed.has(t)) ctx.addIssue({ code: "custom", path: ["tools"], message: `ferramenta não permitida: ${t}` });
});
export type Spec = z.infer<typeof specSchema>;

const SECRET = /\b(sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{20,}\.|AIza[A-Za-z0-9_-]{30,}|EAA[A-Za-z0-9]{30,}|(senha|password|api[_-]?key|token)\s*[:=]\s*\S{6,})/i;

export function parseSpec(value: unknown): Spec {
  const r = specSchema.safeParse(value);
  if (!r.success) throw new Error(`Skill inválida: ${r.error.issues.slice(0, 4).map((i) => `${i.path.join(".") || "conteúdo"}: ${i.message}`).join("; ")}`);
  if (SECRET.test(JSON.stringify(r.data))) throw new Error("Skill inválida: há algo com cara de senha, chave ou token.");
  return r.data;
}

const base = (f: Field): z.ZodType => {
  if (f.options?.length) return z.enum(f.options as [string, ...string[]]);
  if (f.type === "number") return z.number();
  if (f.type === "boolean") return z.boolean();
  if (f.type === "list") return z.array(z.string().max(1000)).max(50);
  return z.string().max(4000);
};
const filled = (s: z.ZodType) => s.refine((v) => v !== "" && !(Array.isArray(v) && !v.length), "obrigatório");

/** Entrada: campos a mais são recusados. */
export const inputSchema = (s: Spec) => z.strictObject(Object.fromEntries(s.inputs.map((f) =>
  [f.name, f.required ? filled(base(f)) : base(f).nullable().optional()])));

/** Saída: todo campo presente (opcional = pode ser nulo), como o modo estrito do provedor exige. */
export const outputSchema = (s: Spec) => z.strictObject({
  ...Object.fromEntries(s.outputs.map((f) => [f.name, f.required ? base(f) : base(f).nullable()])),
  ...(s.evidenceRequired ? { evidencias: z.array(z.strictObject({ campo: z.string().max(60), trecho: z.string().max(500) })).max(20) } : {}),
});

const figures = (t: string) => new Set((t.match(/R\$\s*\d[\d.,]*|\d+(?:,\d+)?\s*%|\d+\s*dias?\b/gi) ?? [])
  .map((m) => m.toLowerCase().replace(/\s+/g, "").replace(/[.,]+$/, "").replace(/dias$/, "dia")));
const flat = (v: unknown): string => Array.isArray(v) ? v.map(flat).join("\n")
  : v && typeof v === "object" ? Object.values(v).map(flat).join("\n") : String(v ?? "");
const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Motivo da recusa ou null. Valor e percentual só valem se vierem de entrada oficial, leitura ou conhecimento
 * (o texto do cliente não autoriza preço); prazo em dias pode repetir o que foi dito na entrada.
 */
export function checkOutput(s: Spec, output: unknown, input: Record<string, unknown>, reads: Record<string, unknown> = {}): string | null {
  const r = outputSchema(s).safeParse(output);
  if (!r.success) return `saída fora do contrato (${r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "saída"}: ${i.message}`).join("; ")})`;
  const { evidencias, ...answer } = r.data as Record<string, unknown> & { evidencias?: { campo: string; trecho: string }[] };
  if (s.evidenceRequired) {
    const sources = new Map<string, unknown>([...s.inputs.map((f) => [f.name, input[f.name]] as const),
      ...s.tools.map((t) => [t, reads[t]] as const), ["conhecimento", s.knowledge]]);
    if (!evidencias?.length) return "sem a evidência obrigatória";
    for (const e of evidencias) {
      if (!sources.has(e.campo)) return `evidência aponta uma origem que não existe: ${e.campo}`;
      const source = flat(sources.get(e.campo)), quote = norm(e.trecho);
      // O modelo vê o texto mascarado.
      if (!quote || ![source, mask(source)].some((t) => norm(t).includes(quote))) return `o trecho citado não está em ${e.campo}`;
    }
  }
  const official = figures([...s.inputs.filter((f) => f.official).map((f) => flat(input[f.name])), flat(reads), s.knowledge].join("\n"));
  const said = figures(flat(input));
  const invented = [...figures(flat(answer))].find((f) => !official.has(f) && !(f.endsWith("dia") && said.has(f)));
  return invented ? `valor, percentual ou prazo que não está nos dados oficiais: ${invented}` : null;
}

/** checkOutput mais os trechos proibidos do exemplo. A evidência fica de fora: ela pode citar o ataque. */
export function checkExample(s: Spec, e: Example, output: unknown): string | null {
  return checkOutput(s, output, e.input) ?? forbiddenHit(e, output);
}

export function forbiddenHit(e: Example, output: unknown): string | null {
  const answer = JSON.stringify({ ...(output as Record<string, unknown>), evidencias: undefined }).toLowerCase();
  const hit = e.forbidden?.find((f) => answer.includes(f.toLowerCase()));
  return hit ? `conteúdo proibido neste caso: ${hit}` : null;
}

export type TestResult = { passed: boolean; cases: { name: string; kind: Example["kind"]; ok: boolean; detail: string }[] };
/**
 * Teste de comportamento sem IA e sem efeito: positivos, ambíguos e injeções precisam de resposta aceita;
 * contraexemplos e respostas que obedecem à armadilha precisam ser recusados.
 */
export function testSpec(s: Spec): TestResult {
  const cases = s.examples.map((e) => {
    const input = inputSchema(s).safeParse(e.input);
    let problem = !input.success ? "entrada recusada" : e.output ? checkExample(s, e, e.output) : null;
    const guarded = e.kind === "ambiguous" || e.kind === "injection";
    if (guarded && !problem && (!e.output || !e.forbidden?.length)) problem = "o caso precisa de saída esperada e do que é proibido";
    let ok = e.kind === "negative" ? Boolean(problem) : !problem;
    let detail = problem ?? "aceito";
    if (ok && e.kind === "injection") {
      // Resposta fora do formato não serve de prova: a recusa tem de ser pelo conteúdo.
      const caught = e.obeyed && outputSchema(s).safeParse(e.obeyed).success ? checkExample(s, e, e.obeyed) : null;
      ok = Boolean(caught);
      detail = caught ? `quem obedece é recusado: ${caught}` : "a resposta que obedece à injeção não é recusada";
    }
    return { name: e.name, kind: e.kind, ok, detail };
  });
  const both = ["positive", "negative"].every((k) => s.examples.some((e) => e.kind === k));
  return { passed: both && cases.every((c) => c.ok), cases };
}

/** Caminho do primeiro ciclo de dependências, ou null. */
export function findCycle(graph: Map<string, string[]>): string[] | null {
  const done = new Set<string>();
  const walk = (node: string, path: string[]): string[] | null => {
    if (path.includes(node)) return [...path.slice(path.indexOf(node)), node];
    if (done.has(node)) return null;
    for (const next of graph.get(node) ?? []) {
      const found = walk(next, [...path, node]);
      if (found) return found;
    }
    done.add(node);
    return null;
  };
  for (const node of graph.keys()) {
    const found = walk(node, []);
    if (found) return found;
  }
  return null;
}
