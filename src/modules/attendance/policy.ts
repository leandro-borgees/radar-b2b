/**
 * Política de resposta automática por operação (`radar_settings.channels.attendance`).
 * Desligada por padrão: só `auto_reply: true` explícito liga. Não substitui ALLOW_LIVE_SEND,
 * consentimento, janela de 24h nem as demais regras de envio.
 */
export type Policy = { autoReply: boolean; billedBy: string; fromHour: number; toHour: number };

export function parsePolicy(channels: unknown): Policy {
  const p = ((channels as { attendance?: Record<string, unknown> } | null)?.attendance ?? {}) as Record<string, unknown>;
  const hour = (v: unknown, fallback: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 24 ? (v as number) : fallback);
  return {
    autoReply: p.auto_reply === true,
    billedBy: typeof p.billed_by === "string" ? p.billed_by.trim().slice(0, 160) : "",
    fromHour: hour(p.from_hour, 9), toHour: hour(p.to_hour, 18),
  };
}
