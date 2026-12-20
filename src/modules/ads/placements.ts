/** Guardas de posicionamento: somente Instagram (feed, stories e reels). */
export const ALLOWED_POSITIONS = ["stream", "story", "reels"] as const;
const allowed: readonly string[] = ALLOWED_POSITIONS;
const FORBIDDEN_KEYS = [
  "facebook_positions", "messenger_positions", "audience_network_positions", "threads_positions", "whatsapp_positions",
];

const isOnlyInstagram = (v: unknown) => Array.isArray(v) && v.length === 1 && v[0] === "instagram";
const isAllowedPositions = (v: unknown) =>
  Array.isArray(v) && v.length > 0 && v.every((p) => typeof p === "string" && allowed.includes(p));
const isEmpty = (v: unknown) =>
  v === undefined || v === null || (typeof v === "object" && Object.keys(v).length === 0);

export function instagramViolations(targeting: Record<string, unknown>): string[] {
  const e: string[] = [];
  if (!isOnlyInstagram(targeting.publisher_platforms))
    e.push("Plataforma deve ser exatamente Instagram (posicionamento automático e outras plataformas são bloqueados).");
  if (!isAllowedPositions(targeting.instagram_positions))
    e.push("Posições do Instagram: apenas feed (stream), stories e reels.");
  for (const k of FORBIDDEN_KEYS) if (targeting[k] !== undefined) e.push(`Campo não permitido: ${k}.`);
  if (targeting.placement_soft_opt_out !== undefined) e.push("placement_soft_opt_out não pode ser usado.");
  return e;
}

/**
 * Confere o que a Meta diz que vai entregar. Ausência de effective_* conta como
 * violação: sem confirmação, não se cria o anúncio.
 */
export function effectiveViolations(adset: Record<string, unknown>): string[] {
  const t = (adset.targeting ?? {}) as Record<string, unknown>;
  const platforms = adset.effective_publisher_platforms ?? t.effective_publisher_platforms;
  const positions = adset.effective_instagram_positions ?? t.effective_instagram_positions;
  const e: string[] = [];
  if (!isOnlyInstagram(platforms))
    e.push(`Plataformas efetivas não confirmadas como só Instagram: ${JSON.stringify(platforms ?? null)}.`);
  if (!isAllowedPositions(positions)) e.push(`Posições efetivas não confirmadas: ${JSON.stringify(positions ?? null)}.`);
  if (!isEmpty(adset.placement_soft_opt_out) || !isEmpty(t.placement_soft_opt_out))
    e.push("A Meta retornou placement_soft_opt_out ativo.");
  return e;
}
