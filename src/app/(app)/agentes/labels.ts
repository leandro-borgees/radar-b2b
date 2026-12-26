export const TASK_STATUS = {
  queued: "Na fila", running: "Em execução", waiting_approval: "Aguardando aprovação", waiting_human: "Aguardando você",
  done: "Concluída", failed: "Falhou", cancelled: "Cancelada", rejected: "Reprovada",
} as const;
export type TaskStatus = keyof typeof TASK_STATUS;
export const TASK_TONE: Record<TaskStatus, "neutral" | "good" | "warn" | "bad"> = {
  queued: "neutral", running: "neutral", waiting_approval: "warn", waiting_human: "warn",
  done: "good", failed: "bad", cancelled: "neutral", rejected: "bad",
};
export const AUTONOMY = { suggest: "Somente sugerir", draft: "Criar rascunhos", execute: "Executar no Radar" } as const;
export const TIER = { economy: "Econômico", standard: "Padrão", advanced: "Avançado" } as const;
/** Custo estimado em milionésimos de dólar. */
export const usd = (micros: number) => `US$ ${(micros / 1_000_000).toFixed(4).replace(".", ",")}`;
export const PAUSE_NOTE = "A interrupção vale para os agentes de IA e os trabalhos automáticos: sequências de WhatsApp, conversões, importação de anúncios, PNCP, radar de eventos, sinais e pontuação. O que você fizer à mão continua funcionando.";
