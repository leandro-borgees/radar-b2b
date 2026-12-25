/** Recomendações por regras a partir de observações públicas. Puro; não copia texto nem criativo de concorrente. */
import { daysBetween } from "@/modules/radar/deadline";

export const OBSERVATION_KINDS = ["product", "price", "offer", "positioning", "ad"] as const;
export type ObservationKind = (typeof OBSERVATION_KINDS)[number];
export const OBSERVATION_LABEL: Record<ObservationKind, string> =
  { product: "Produto", price: "Preço público", offer: "Oferta", positioning: "Posicionamento", ad: "Anúncio público" };
export const OBSERVATION_STALE_DAYS = 90;

export type Observation = { competitor_id: string; kind: ObservationKind; price_cents: number | null; observed_at: string };

export function recommendations(list: Observation[], today: string): string[] {
  if (!list.length) return [];
  const fresh = list.filter((o) => daysBetween(o.observed_at.slice(0, 10), today) <= OBSERVATION_STALE_DAYS);
  const out: string[] = [];
  const stale = list.length - fresh.length;
  if (stale) out.push(`${stale} observação(ões) com mais de ${OBSERVATION_STALE_DAYS} dias: confira de novo na fonte antes de usar.`);
  const who = (kind: ObservationKind) => new Set(fresh.filter((o) => o.kind === kind).map((o) => o.competitor_id)).size;
  const priced = fresh.filter((o) => o.price_cents !== null).length;
  if (priced) out.push(`${priced} preço(s) publicado(s): compare com o seu catálogo considerando quantidade, gravação, frete e prazo, que podem não ser equivalentes.`);
  else if (who("product")) out.push("Há produtos observados sem preço publicado: não estime o preço; destaque prazo, personalização e atendimento.");
  if (who("offer")) out.push(`${who("offer")} concorrente(s) com oferta ativa: avalie uma condição própria (por exemplo, amostra ou kit por ocasião) dentro da sua margem mínima.`);
  if (who("ad")) out.push(`${who("ad")} concorrente(s) anunciando: escreva peças originais com os seus diferenciais; não reutilize texto, imagem ou vídeo deles.`);
  if (who("positioning")) out.push("Compare o posicionamento observado com o seu e escolha um diferencial que você comprove (prazo, região atendida, quantidade mínima).");
  return out;
}
