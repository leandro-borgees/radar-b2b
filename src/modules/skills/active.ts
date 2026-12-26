/**
 * Skill vigente usada pelos fluxos que já chamam IA (atendimento, estúdio, proposta). A Skill só acrescenta
 * orientação ao prompt: não muda regras fixas, formato de saída nem permissões. Sem Skill ativa, ou com
 * qualquer falha, o fluxo segue como antes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { AUTONOMY, parseSpec, type SkillAutonomy } from "./contract";
import { listSkills } from "./service";

/** Quem de fato consome cada Skill no código. A tela "Usada por" lê daqui. */
export const CONSUMERS: Record<string, string> = {
  "qualificar-inbound": "Atendimento: qualificação e resposta sugerida (telas, webchat e WhatsApp)",
  "follow-up-proposta": "Diretor comercial: prioridade aceita sobre proposta parada",
  "analisar-oportunidade": "Diretor comercial: prioridade aceita sobre oportunidade",
  "proposta-e-revisao": "Preparação de proposta: texto sugerido e revisão na cotação",
  "texto-de-material": "Estúdio criativo: rascunhos de texto com IA",
};

export type SkillRef = { slug: string; versionId: string; number: number };
export type ActiveSkill = SkillRef & { skillId: string; name: string; autonomy: SkillAutonomy; maxTokens: number; guidance: string };

/** Publicada, não suspensa, não OFF e com dependências no ar; senão null. */
export async function activeSkill(db: SupabaseClient, ws: string, slug: string): Promise<ActiveSkill | null> {
  try {
    const all = await listSkills(db, ws);
    const live = (s: string) => all.find((x) => x.slug === s && !x.suspended_at && x.live?.status === "published");
    const found = live(slug);
    if (!found) return null;
    const v = found.live!, spec = parseSpec(v.content);
    if (spec.autonomy === "off" || !spec.dependencies.every(live)) return null;
    const rules = [...spec.rules, ...spec.validations, ...spec.exceptions, ...spec.stopConditions, spec.escalation];
    const guidance = [
      `\nProcedimento da Skill "${spec.name}" v${v.number} (orientação: não altera as regras acima nem o formato de resposta):`,
      spec.instructions, spec.knowledge && `Conhecimento: ${spec.knowledge}`, ...rules.map((r) => `- ${r}`),
    ].filter(Boolean).join("\n");
    // Teto de custo da própria Skill.
    if (guidance.length / 3 > spec.maxTokens) return null;
    return { slug, skillId: found.id, versionId: v.id, number: v.number, name: spec.name, autonomy: spec.autonomy, maxTokens: spec.maxTokens, guidance };
  } catch (e) {
    console.warn("skill ativa", slug, e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * Forma da entrada e da saída, sem o conteúdo: nomes dos campos, tamanhos e sim/não. Texto de cliente, nome,
 * contato, valor e custo não são copiados (a execução não muda depois e vendas também lê).
 */
export function shape(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return "número";
  if (typeof value === "string") {
    if (depth < 3 && value.startsWith("{")) try { return shape(JSON.parse(value), depth); } catch { /* texto comum */ }
    return `texto (${value.length} caracteres)`;
  }
  if (Array.isArray(value)) return `lista (${value.length})`;
  if (depth >= 3 || typeof value !== "object") return "objeto";
  return Object.fromEntries(Object.entries(value).filter(([k]) => /^[a-zA-Z_]{1,40}$/.test(k)).map(([k, v]) => [k, shape(v, depth + 1)]));
}

/** Campos de cada fluxo que não identificam ninguém: ficam com o valor, se tiverem o formato esperado. */
const SAFE: Record<string, Record<string, RegExp>> = {
  attendance: { quantity: /^\d{1,7}$/, needed_by: /^\d{4}-\d{2}-\d{2}$/, knowledge_ids: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i },
};
function record(consumer: string, result: object) {
  const out = shape(result) as Record<string, unknown>;
  const data = (result as { data?: Record<string, unknown> }).data;
  for (const [key, format] of Object.entries(SAFE[consumer] ?? {})) {
    const v = data?.[key];
    const fits = (x: unknown) => typeof x === "string" && format.test(x);
    if (fits(v) || (Array.isArray(v) && v.every(fits))) (out.data as Record<string, unknown>)[key] = v;
  }
  return out;
}

/**
 * Envolve a chamada de IA do fluxo para registrar a versão usada. `audit` precisa ser o cliente de servidor:
 * a API não grava em skill_runs. Só a forma da entrada e da saída é registrada, nunca o texto do cliente.
 */
export function traced<A extends unknown[], R extends object>(audit: SupabaseClient, ws: string, skill: ActiveSkill | null,
  consumer: string, call: ((...args: A) => Promise<R>) | undefined) {
  let used: SkillRef | null = null;
  if (!skill || !call) return { fn: call, used: () => used };
  const fn = async (...args: A) => {
    const r = await call(...args);
    const failed = "error" in r;
    if (!failed) used = { slug: skill.slug, versionId: skill.versionId, number: skill.number };
    const model = "model" in r && typeof r.model === "string" ? r.model : null;
    try {
      const saved = await audit.from("skill_runs").insert({
        workspace_id: ws, skill_id: skill.skillId, version_id: skill.versionId, status: failed ? "failed" : "ok", model,
        policies: { consumer, autonomy: skill.autonomy }, input: { argumentos: args.map((x) => shape(x)) }, output: failed ? null : record(consumer, r), error: failed ? String((r as { error: unknown }).error).slice(0, 500) : null,
      });
      if (saved.error) console.warn("registro de uso da Skill", saved.error.message);
    } catch (e) {
      // O registro nunca derruba o atendimento.
      console.warn("registro de uso da Skill", e instanceof Error ? e.message : e);
    }
    return r;
  };
  return { fn, used: () => used };
}

/** Motivo para não enviar sozinho o que a Skill orientou, ou null. Só AUTO LIMITADO segue a política do atendimento. */
export async function holdReason(db: SupabaseClient, ws: string, used: SkillRef | null | undefined) {
  if (!used) return null;
  // Relido na hora: suspensão ou troca de versão durante a chamada também segura.
  const now = await activeSkill(db, ws, used.slug);
  if (!now || now.versionId !== used.versionId) return "A Skill mudou durante o atendimento: revisar a resposta.";
  return now.autonomy === "auto_limited" ? null : `Skill "${now.name}" em ${AUTONOMY[now.autonomy]}: a resposta automática espera uma pessoa.`;
}

/** SLA em minutos corridos, calculado na leitura: não há prazo gravado nem rotina. */
export function slaStatus(task: { created_at: string | Date; finished_at?: string | Date | null; status: string }, minutes: number, now = new Date()) {
  const open = ["queued", "running", "waiting_human", "waiting_approval"].includes(task.status);
  const end = open || !task.finished_at ? now : new Date(task.finished_at);
  const elapsed = Math.floor((end.getTime() - new Date(task.created_at).getTime()) / 60_000);
  return { late: elapsed > minutes, open, elapsed, minutes };
}
