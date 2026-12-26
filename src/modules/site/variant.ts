/** Alocação estável do teste A/B e leitura do resultado. Puro. */
export const VISITOR_COOKIE = "radar-v";
export const validVisitor = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/.test(v);

/** FNV-1a: o mesmo visitante vê sempre a mesma variante do mesmo teste. Sem identificador, vê a A. */
export function allocate(visitor: string | undefined, experimentId: string, splitB: number): "a" | "b" {
  if (!validVisitor(visitor)) return "a";
  let h = 0x811c9dc5;
  for (const c of `${experimentId}:${visitor}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h % 100 < splitB ? "b" : "a";
}

/** Intervalo de Wilson a 95%. */
export function interval(success: number, total: number): [number, number] | null {
  if (!total) return null;
  const z = 1.96, p = success / total, d = 1 + (z * z) / total;
  const mid = p + (z * z) / (2 * total), half = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return [Math.max(0, (mid - half) / d), Math.min(1, (mid + half) / d)];
}

export type Arm = { views: number; leads: number; orders: number };

/** Só aponta diferença com amostra e janela mínimas e intervalos separados. Nunca troca a página sozinho. */
export function conclude(a: Arm, b: Arm, rules: { minSample: number; minDays: number; days: number }): { winner: "a" | "b" | null; text: string } {
  if (a.views < rules.minSample || b.views < rules.minSample)
    return { winner: null, text: `Inconclusivo: mínimo de ${rules.minSample} visitantes por variante (A: ${a.views}, B: ${b.views}).` };
  if (rules.days < rules.minDays) return { winner: null, text: `Inconclusivo: a janela mínima é de ${rules.minDays} dias (${Math.floor(rules.days)} até agora).` };
  const ia = interval(a.leads, a.views)!, ib = interval(b.leads, b.views)!;
  if (ia[1] < ib[0]) return { winner: "b", text: "B gerou mais leads, com intervalos separados (95%). Publicar é decisão sua." };
  if (ib[1] < ia[0]) return { winner: "a", text: "A gerou mais leads, com intervalos separados (95%)." };
  return { winner: null, text: "Inconclusivo: os intervalos de 95% se cruzam; a diferença pode ser acaso." };
}
