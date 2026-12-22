import { publicItems } from "./pricing";

/** O que a arte representa: item, variante, gravação e quantidade. Preço e ordem das linhas não contam. */
const specKey = (items: unknown) =>
  JSON.stringify(publicItems(items).map((i) => JSON.stringify([i.description, i.variant, i.engraving, i.quantity])).sort());

type Version = { id: string; items: unknown };

/**
 * A arte aprovada vale para a versão aprovada? Espelha o gatilho da migração 0007.
 * quote_version_id undefined = migração ainda não aplicada; null = sem versão ligada (não libera).
 */
export function artReleases(art: { quote_version_id?: string | null }, approved: Version, versions: Version[]) {
  if (art.quote_version_id === undefined) return true;
  if (art.quote_version_id === approved.id) return true;
  const bound = versions.find((v) => v.id === art.quote_version_id);
  return !!bound && specKey(bound.items) === specKey(approved.items);
}
