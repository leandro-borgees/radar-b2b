/**
 * Peça aprovada no estúdio usada no anúncio (só texto; imagem não). O texto é copiado sem cortes para o
 * spec junto com a identidade e o hash da peça; na publicação a peça é relida e tem de ser a mesma.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { loadAsset, recheckAsset, type AssetRow } from "@/modules/studio/service";
import { googleSpecSchema, instagramSpecSchema, type Channel, type StudioRef } from "./spec";

export const PIECE_KINDS = ["ad_text", "post", "banner"];
const APPROVED = ["approved", "exported"];

const parts = (body: string) => ({
  title: /^T[íi]tulo:\s*(.+)$/m.exec(body)?.[1].trim(), description: /^Descri[çc][ãa]o:\s*(.+)$/m.exec(body)?.[1].trim(),
});
const ref = (a: AssetRow, texts: string[]): StudioRef => ({ assetId: a.id, version: a.version, hash: sha256(a.body ?? ""), texts });

/** Devolve o novo spec ou o motivo da recusa. `group`: grupo de anúncios do Google. */
export function applyPiece(channel: Channel, spec: unknown, a: AssetRow, group = 0): { spec: Record<string, unknown> } | { error: string } {
  if (!APPROVED.includes(a.status) || a.is_simulation) return { error: "Só peça aprovada, e que não seja simulação, entra no anúncio." };
  const body = (a.body ?? "").trim();
  if (!PIECE_KINDS.includes(a.kind) || !body) return { error: "Este tipo de peça não serve como texto de anúncio." };
  const { title, description } = parts(body);
  if (channel === "instagram") {
    const s = instagramSpecSchema.parse(spec);
    const primaryText = title && description ? description : body;
    const headline = title && description ? title : s.headline;
    const texts = title && description ? [headline, primaryText] : [primaryText];
    return { spec: { ...s, primaryText, headline, studio: ref(a, texts) } };
  }
  const s = googleSpecSchema.parse(spec);
  const g = s.adGroups[group];
  if (!g) return { error: "Escolha um grupo de anúncios salvo." };
  if (!title || !description) return { error: "No Google a peça precisa ter as linhas \"Título:\" e \"Descrição:\"." };
  if (title.length > 30) return { error: `O título da peça tem ${title.length} caracteres; o limite é 30. Ajuste no estúdio.` };
  if (description.length > 90) return { error: `A descrição da peça tem ${description.length} caracteres; o limite é 90. Ajuste no estúdio.` };
  const headlines = g.headlines.includes(title) ? g.headlines : [...g.headlines, title];
  const descriptions = g.descriptions.includes(description) ? g.descriptions : [...g.descriptions, description];
  if (headlines.length > 15 || descriptions.length > 4) return { error: "O grupo já está cheio. Remova um título ou uma descrição antes." };
  const adGroups = s.adGroups.map((x, i) => (i === group ? { ...g, headlines, descriptions } : x));
  return { spec: { ...s, adGroups, studio: ref(a, [title, description]) } };
}

function present(spec: unknown, texts: string[]) {
  const s = spec as { primaryText?: string; headline?: string; adGroups?: { headlines?: string[]; descriptions?: string[] }[] };
  // O navegador envia quebra de linha como CRLF.
  const lf = (t = "") => t.replace(/\r\n/g, "\n").trim();
  const all = new Set([s.primaryText, s.headline, ...(s.adGroups ?? []).flatMap((g) => [...g.headlines ?? [], ...g.descriptions ?? []])].map(lf));
  return texts.every((t) => all.has(lf(t)));
}

/** O formulário reconstrói o spec: a referência só sobrevive se o texto da peça continuar inteiro. */
export function keepPiece<T extends object>(previous: unknown, next: T): { spec: T; dropped: boolean } {
  const studio = (previous as { studio?: StudioRef } | null)?.studio;
  if (!studio) return { spec: next, dropped: false };
  return present(next, studio.texts)
    ? { spec: { ...next, studio }, dropped: false } : { spec: next, dropped: true };
}

/** Na publicação: a peça ainda existe, segue aprovada, é a mesma e o cadastro não mudou. */
export async function pieceBlockers(db: SupabaseClient, ws: string, spec: unknown): Promise<string[]> {
  const studio = (spec as { studio?: StudioRef } | null)?.studio;
  if (!studio) return [];
  const a = await loadAsset(db, ws, studio.assetId);
  if (!a || !APPROVED.includes(a.status) || a.is_simulation) return ["A peça do estúdio usada no anúncio não está mais aprovada."];
  if (sha256(a.body ?? "") !== studio.hash || !present(spec, studio.texts)) return ["A peça do estúdio difere do texto do anúncio. Anexe de novo."];
  return (await recheckAsset(db, ws, a)).length ? ["O cadastro ou a marca mudou depois da aprovação da peça. Crie uma nova versão."] : [];
}
