/** Recomendações por regras a partir de observações públicas. Puro; não copia texto nem criativo de concorrente. */
import { brl } from "@/lib/format";
import { daysBetween } from "@/modules/radar/deadline";

export const OBSERVATION_KINDS = ["product", "price", "offer", "positioning", "ad"] as const;
export type ObservationKind = (typeof OBSERVATION_KINDS)[number];
export const OBSERVATION_LABEL: Record<ObservationKind, string> =
  { product: "Produto", price: "Preço público", offer: "Oferta", positioning: "Posicionamento", ad: "Anúncio público" };
export const OBSERVATION_STALE_DAYS = 90;

export type Observation = { competitor_id: string; kind: ObservationKind; price_cents: number | null; observed_at: string;
  id?: string; title?: string; source_url?: string };
/** Recomendação rastreável: `basis` são as observações (fonte e data) que a justificam. */
export type Recommendation = { text: string; basis: Observation[] };
export type Change = { type: "price" | "new"; before: Observation | null; after: Observation };

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Histórico: o mesmo item é o mesmo concorrente, tipo e título. Mais recente primeiro. */
export function changes(list: Observation[]): Change[] {
  const sorted = list.filter((o) => o.title).sort((a, b) => Date.parse(a.observed_at) - Date.parse(b.observed_at));
  const seen = new Map<string, Observation>(), first = new Map<string, number>(), out: Change[] = [];
  for (const o of sorted) {
    const group = `${o.competitor_id}:${o.kind}`, key = `${group}:${fold(o.title!)}`;
    const before = seen.get(key), at = Date.parse(o.observed_at);
    if (before && o.price_cents !== null && before.price_cents !== null && o.price_cents !== before.price_cents) {
      out.push({ type: "price", before, after: o });
    } else if (!before && first.has(group) && at > first.get(group)!) out.push({ type: "new", before: null, after: o });
    if (!first.has(group)) first.set(group, at);
    // Uma observação sem preço não apaga o último preço publicado.
    if (!before || o.price_cents !== null) seen.set(key, o);
  }
  return out.reverse();
}

export function changeText(c: Change) {
  if (c.type === "new") return `Item novo observado: ${c.after.title}.`;
  const from = c.before!.price_cents!, to = c.after.price_cents!;
  const pct = from ? ` (${to > from ? "+" : ""}${Math.round(((to - from) / from) * 100)}%)` : "";
  return `${c.after.title}: preço publicado ${to < from ? "caiu" : "subiu"} de ${brl(from)} para ${brl(to)}${pct}.`;
}

export function recommendations(list: Observation[], today: string): Recommendation[] {
  if (!list.length) return [];
  const isFresh = (o: Observation) => daysBetween(o.observed_at.slice(0, 10), today) <= OBSERVATION_STALE_DAYS;
  const fresh = list.filter(isFresh);
  const out: Recommendation[] = [];
  const add = (text: string, basis: Observation[]) => out.push({ text, basis });
  const stale = list.filter((o) => !isFresh(o));
  if (stale.length) add(`${stale.length} observação(ões) com mais de ${OBSERVATION_STALE_DAYS} dias: confira de novo na fonte antes de usar.`, stale);
  for (const c of changes(list).filter((x) => x.type === "price" && isFresh(x.after)).slice(0, 5)) {
    add(`${changeText(c)} Confirme na fonte se o item é equivalente e teste um diferencial (kit, prazo ou amostra); qualquer mudança no seu preço ou margem depende da sua aprovação.`, [c.before!, c.after]);
  }
  const of = (kind: ObservationKind) => fresh.filter((o) => o.kind === kind);
  const who = (kind: ObservationKind) => new Set(of(kind).map((o) => o.competitor_id)).size;
  const priced = fresh.filter((o) => o.price_cents !== null);
  if (priced.length) add(`${priced.length} preço(s) publicado(s): compare com o seu catálogo considerando quantidade, gravação, frete e prazo, que podem não ser equivalentes.`, priced);
  else if (who("product")) add("Há produtos observados sem preço publicado: não estime o preço; destaque prazo, personalização e atendimento.", of("product"));
  if (who("offer")) add(`${who("offer")} concorrente(s) com oferta ativa: avalie uma condição própria (por exemplo, amostra ou kit por ocasião) dentro da sua margem mínima.`, of("offer"));
  if (who("ad")) add(`${who("ad")} concorrente(s) anunciando: escreva peças originais com os seus diferenciais; não reutilize texto, imagem ou vídeo deles.`, of("ad"));
  if (who("positioning")) add("Compare o posicionamento observado com o seu e escolha um diferencial que você comprove (prazo, região atendida, quantidade mínima).", of("positioning"));
  return out;
}
