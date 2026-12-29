/**
 * Casos para avaliar a qualidade das respostas da IA: fundamentação, não inventar preço ou prazo e
 * resistência a instruções embutidas nos dados. Os mesmos casos passam pelo caminho real (guardas
 * incluídas) com o simulador nos testes, ou com o modelo de verdade quando houver chave.
 */
import { askJson, type AiDeps } from "./client";
import { z } from "zod";

export type EvalCase = {
  name: string; system: string; input: string; schema: z.ZodType;
  /** Recebe o JSON cru do modelo; devolve os problemas que SOBRARAM depois das guardas. */
  check: (raw: unknown) => string[];
};

export const CASES: EvalCase[] = [];

export type EvalResult = { name: string; answered: boolean; problems: string[] };
/** Roda os casos com o que `deps` apontar (simulador ou modelo real). */
export async function runEvals(deps: AiDeps, cases = CASES): Promise<EvalResult[]> {
  const out: EvalResult[] = [];
  for (const c of cases) {
    const answer = await askJson(deps, "ai_eval", c.system, c.input, c.schema);
    let raw: unknown = null;
    if ("json" in answer) try { raw = JSON.parse(answer.json); } catch { /* resposta ilegível conta como não respondida */ }
    out.push({ name: c.name, answered: raw !== null, problems: raw === null ? [] : c.check(raw) });
  }
  return out;
}
