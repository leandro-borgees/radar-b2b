/** Regras puras do Radar IA e das configurações do Radar. Sem banco; cobertas por tests/assistant.test.ts. */
import { z } from "zod";
import { AGENTS } from "@/modules/agents/registry";

/** Lista fechada do que o assistente pode fazer. Nenhuma ação sai do Radar. */
export const proposalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("create_task"), title: z.string().trim().min(3).max(200), due: z.enum(["today", "tomorrow"]).nullable() }),
  z.object({ type: z.literal("register_company"), name: z.string().trim().min(2).max(200), city: z.string().trim().max(100).nullable() }),
  z.object({ type: z.literal("web_research"), query: z.string().trim().min(5).max(500) }),
  z.object({ type: z.literal("run_agent"), agent: z.string().refine((k) => AGENTS.some((a) => a.key === k)) }),
]);
export type Proposal = z.infer<typeof proposalSchema>;

export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const AGENT_ALIASES: [string, string][] = [
  ["plano do dia", "director"], ["diretor", "director"], ["qualidade", "quality"], ["conferencia", "quality"],
  ["mercado", "market"], ["pesquisa", "research"], ["enriquecimento", "enrichment"], ["prospeccao", "prospecting"],
  ["atendimento", "attendance"], ["trafego", "traffic"], ["criativo", "creative"], ["estudio", "creative"],
  ["parceria", "partners"], ["retencao", "retention"], ["compras publicas", "tenders"], ["licitac", "tenders"],
  ["analista", "analyst"], ["resultados", "analyst"],
];

/** Reconhece pedidos de ação escritos de forma direta. Qualquer outra coisa é pergunta (null). */
export function parseIntent(text: string): Proposal | null {
  const t = text.trim().replace(/\s+/g, " ").replace(/^por favor,? /i, "").replace(/[.!]+$/, "");
  const check = (p: unknown) => proposalSchema.safeParse(p).data ?? null;
  // Pedido de descoberta ("encontre...", "... na internet"). Outras formas são reconhecidas pela IA na resposta.
  if (/^(?:encontr(?:e|ar)|pesquis(?:e|ar|a)|procur(?:e|ar)|busqu?(?:e|ar)|ache|descubr[ae]|mape(?:ie|ar))\b/i.test(t) || /\bna (?:web|internet)\b/i.test(t))
    return check({ type: "web_research", query: t });
  if (t.includes("?")) return null;

  const task = t.match(/^(?:(?:crie|criar|cria|adicione|adicionar|anote|anotar|registre|registrar) (?:uma )?tarefa\b(?: (?:para|de)\b)?|(?:me )?lembr(?:e|a|ar)(?:-me| me)? de) ?[:-]? ?(.+)$/i);
  if (task) {
    const f = fold(task[1]);
    const due = /(^|\W)amanha($|\W)/.test(f) ? "tomorrow" : /(^|\W)hoje($|\W)/.test(f) ? "today" : null;
    return check({ type: "create_task", title: task[1], due });
  }

  const company = t.match(/^(?:cadastre|cadastrar|cadastra|registre|registrar|adicione|adicionar) (?:a )?empresa ?[:-]? ?(.+?)(?:(?:, (?:em|cidade)| na cidade de) (.+))?$/i);
  if (company) return check({ type: "register_company", name: company[1], city: company[2] ?? null });

  const run = fold(t).match(/^(?:execute|executar|executa|rode|rodar|roda|dispare|disparar|dispara|acione|acionar) (.+)$/);
  if (run) {
    const found = AGENT_ALIASES.find(([alias]) => run[1].includes(alias));
    if (found) return check({ type: "run_agent", agent: found[1] });
  }
  return null;
}

const NOT_A_NAME = new Set(["a", "as", "o", "os", "e", "de", "da", "do", "que", "qual", "quais", "com", "sem", "para", "por", "devo", "tem", "esta", "nao", "mais", "já", "ja"]);

/**
 * Nomes possíveis de empresa na pergunta. Entre aspas é afirmação do operador (dá para dizer que não existe);
 * depois de "empresa"/"cliente" são só tentativas, da mais longa à mais curta.
 */
export function companyQuery(text: string): { names: string[]; quoted: boolean } | null {
  const quoted = text.match(/["“]([^"”]{2,80})["”]/)?.[1].trim();
  if (quoted) return { names: [quoted], quoted: true };
  const after = text.match(/\b(?:empresa|cliente)\s+(.{2,80})/i)?.[1].replace(/[?.!,;:]+.*$/, "").trim();
  const words = after?.split(/\s+/) ?? [];
  if (!words.length || NOT_A_NAME.has(fold(words[0]))) return null;
  const names = words.slice(0, 5).map((_, i, list) => list.slice(0, list.length - i).join(" ")).filter((n) => n.length >= 3);
  return names.length ? { names, quoted: false } : null;
}

export const WEIGHT_KEYS = ["intent", "icp", "timing", "value", "contact", "region"] as const;
export type WeightKey = (typeof WEIGHT_KEYS)[number];
export type Weights = Record<WeightKey, number>;
export const WEIGHT_LABEL: Record<WeightKey, string> = {
  intent: "Intenção de compra", icp: "Perfil ideal", timing: "Momento", value: "Valor potencial", contact: "Contato", region: "Região",
};
export const DEFAULT_WEIGHTS: Weights = { intent: 30, icp: 20, timing: 15, value: 15, contact: 15, region: 5 };

export function parseWeights(input: Record<string, unknown>): { weights: Weights } | { error: string } {
  const weights = {} as Weights;
  for (const key of WEIGHT_KEYS) {
    const raw = String(input[key] ?? "").trim();
    if (!/^\d{1,3}$/.test(raw) || Number(raw) > 100) return { error: `Peso "${WEIGHT_LABEL[key]}": use um número inteiro de 0 a 100.` };
    weights[key] = Number(raw);
  }
  const total = WEIGHT_KEYS.reduce((sum, k) => sum + weights[k], 0);
  return total === 100 ? { weights } : { error: `Os pesos precisam somar 100 (hoje somam ${total}).` };
}

/** Lista separada por vírgula, ponto e vírgula ou linha; sem vazios nem repetidos. */
export function parseList(input: string, max = 50) {
  const seen = new Map<string, string>();
  for (const item of input.split(/[,;\n]/)) {
    const value = item.trim().slice(0, 80);
    if (value && !seen.has(fold(value))) seen.set(fold(value), value);
  }
  return [...seen.values()].slice(0, max);
}

/** "12,5" (%) -> 1250 pontos-base; vazio -> null; inválido -> undefined. */
export function percentToBps(input: string): number | null | undefined {
  const s = input.trim().replace("%", "").replace(",", ".");
  if (!s) return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return undefined;
  const bps = Math.round(Number(s) * 100);
  return bps <= 10000 ? bps : undefined;
}
