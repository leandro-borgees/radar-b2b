/**
 * Peça aprovada no estúdio usada no anúncio. O texto é copiado sem cortes para o spec junto com a
 * identidade e o hash da peça; a imagem entra pela identidade e o hash dos bytes. Na publicação ambos
 * são relidos e têm de ser os mesmos.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { PENDING as MEDIA_PENDING, reviewedHash } from "@/modules/quality/media";
import { loadAsset, recheckAsset, type AssetRow } from "@/modules/studio/service";
import { googleSpecSchema, instagramSpecSchema, type Channel, type StudioImage, type StudioRef } from "./spec";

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

/** Imagem aprovada do estúdio (ilustração por IA inclusive; mockup leva arte de cliente e fica de fora). */
export const usableImage = (a: AssetRow | null): a is AssetRow & { storage_path: string } =>
  !!a && a.kind === "image" && APPROVED.includes(a.status) && !!a.storage_path;

export type Download = (path: string) => Promise<Uint8Array>;
export const storageDownload = (admin: SupabaseClient): Download => async (path) => {
  const { data, error } = await admin.storage.from("private-files").download(path);
  if (error || !data) throw new Error(`Imagem não encontrada no armazenamento${error ? `: ${error.message}` : "."}`);
  return new Uint8Array(await data.arrayBuffer());
};

/** A imagem escolhida substitui o hash ou a URL digitados. Só campanha do Instagram (Meta) aceita. */
export function attachImage(spec: unknown, a: AssetRow, bytes: Uint8Array) {
  const s = instagramSpecSchema.parse(spec);
  return { ...s, imageHash: "", imageUrl: "", studioImage: { assetId: a.id, version: a.version, sha256: sha256(bytes) } };
}

/** O formulário não carrega a referência: ela continua, a menos que se digite outra imagem. */
export function keepImage<T extends object>(previous: unknown, next: T): { spec: T; dropped: boolean } {
  const studioImage = (previous as { studioImage?: StudioImage } | null)?.studioImage;
  if (!studioImage) return { spec: next, dropped: false };
  const typed = next as { imageHash?: string; imageUrl?: string };
  return typed.imageHash || typed.imageUrl ? { spec: next, dropped: true } : { spec: { ...next, studioImage }, dropped: false };
}

/** Os bytes que vão para a plataforma: a imagem segue aprovada e é exatamente a que o hash cobre. */
export async function imageBytes(db: SupabaseClient, ws: string, ref: StudioImage, download: Download): Promise<Uint8Array> {
  const a = await loadAsset(db, ws, ref.assetId);
  if (!usableImage(a)) throw new Error(IMAGE_REVOKED);
  const bytes = await download(a.storage_path);
  if (sha256(bytes) !== ref.sha256) throw new Error("O arquivo da imagem difere do que foi aprovado. Anexe de novo.");
  return bytes;
}
const IMAGE_REVOKED = "A imagem do estúdio usada no anúncio não está mais aprovada.";

/** Na publicação: a peça ainda existe, segue aprovada, é a mesma e o cadastro não mudou. */
export async function pieceBlockers(db: SupabaseClient, ws: string, spec: unknown): Promise<string[]> {
  const image = (spec as { studioImage?: StudioImage } | null)?.studioImage;
  const asset = image ? await loadAsset(db, ws, image.assetId) : null;
  const revoked = image && !usableImage(asset) ? [IMAGE_REVOKED]
    // Sem a migração 0063 vale só a aprovação da peça ("unavailable").
    : image && await reviewedHash(db, ws, image.assetId, image.sha256) === "pending" ? [MEDIA_PENDING] : [];
  return [...revoked, ...await textBlockers(db, ws, spec)];
}

async function textBlockers(db: SupabaseClient, ws: string, spec: unknown): Promise<string[]> {
  const studio = (spec as { studio?: StudioRef } | null)?.studio;
  if (!studio) return [];
  const a = await loadAsset(db, ws, studio.assetId);
  if (!a || !APPROVED.includes(a.status) || a.is_simulation) return ["A peça do estúdio usada no anúncio não está mais aprovada."];
  if (sha256(a.body ?? "") !== studio.hash || !present(spec, studio.texts)) return ["A peça do estúdio difere do texto do anúncio. Anexe de novo."];
  return (await recheckAsset(db, ws, a)).length ? ["O cadastro ou a marca mudou depois da aprovação da peça. Crie uma nova versão."] : [];
}
