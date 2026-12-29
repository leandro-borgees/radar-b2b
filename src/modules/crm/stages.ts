/**
 * Identidade estável das etapas do funil (coluna `key`, migração 0061). Puro.
 * O nome padrão só vale quando nenhuma etapa da operação tem a chave (banco sem a 0061).
 */
export const STAGE_NAMES = {
  entry: "Oportunidade", contact: "Contato iniciado", qualified: "Qualificada", quote: "Cotação",
  proposal: "Proposta enviada", negotiation: "Negociação",
} as const;
export type StageKey = keyof typeof STAGE_NAMES;
type Stage = { name: string; key?: string | null };

const keyOfName = (name: string) => (Object.keys(STAGE_NAMES) as StageKey[]).find((k) => STAGE_NAMES[k] === name);

export function stageByKey<T extends Stage>(stages: T[], key: StageKey): T | undefined {
  return stages.find((s) => s.key === key) ?? stages.find((s) => !s.key && s.name === STAGE_NAMES[key]);
}

/** Resolve um nome padrão pedido pelo código, mesmo que a etapa tenha sido renomeada. */
export function stageByDefaultName<T extends Stage>(stages: T[], name: string): T | undefined {
  const key = keyOfName(name);
  return key ? stageByKey(stages, key) : stages.find((s) => s.name === name);
}

/** Nome padrão da etapa (para regras que comparam texto); sem chave, o próprio nome. */
export const canonicalStage = (s: Stage): string => (s.key && s.key in STAGE_NAMES ? STAGE_NAMES[s.key as StageKey] : s.name);
