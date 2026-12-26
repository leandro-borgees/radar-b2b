/**
 * Imagem e vídeo não têm como ser conferidos por texto, e não há modelo visual ligado aqui: quem confere é uma
 * pessoa, item a item, e a conferência vale só para aquele arquivo (migração 0063).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { missingTable } from "@/modules/reports/sales";

export const MEDIA_KINDS = ["image", "video", "mockup"];
export const MEDIA_CHECKS = {
  rights: "Há direito de uso da imagem, da música e das pessoas que aparecem",
  claims: "Texto dentro da arte sem promessa, preço ou prazo que não esteja no cadastro",
  brand: "Marca e produto corretos, sem logotipo de terceiros",
  readable: "Texto legível no tamanho em que será publicado",
  privacy: "Sem dado pessoal, documento, tela ou placa identificável",
  content: "Sem conteúdo impróprio ou incompatível com a operação",
} as const;
export const PENDING = "Revisão humana da imagem ou do vídeo pendente. Confira o arquivo na página da peça antes de publicar.";

export type MediaState = "reviewed" | "pending" | "unavailable";
type Asset = { id: string; kind: string; storage_path: string | null };

/**
 * SHA-256 do arquivo. Quem agenda pode não ter leitura no armazenamento (papel de mídia): aí lê o servidor, depois que
 * a peça já foi lida com a permissão de quem chamou. Sem conseguir ler: null, e nada é considerado conferido.
 */
async function fileHash(db: SupabaseClient, path: string) {
  const read = async (client: SupabaseClient) => (await client.storage.from("private-files").download(path)).data;
  try {
    let file = await read(db).catch(() => null);
    if (!file) file = await read((await import("@/lib/supabase/admin")).adminClient());
    return file ? createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex") : null;
  } catch {
    return null;
  }
}

/** `unavailable` = migração 0063 não aplicada. Falha de leitura lança: nada sai sem conferir. */
export async function mediaState(db: SupabaseClient, ws: string, a: Asset): Promise<MediaState> {
  const { data, error } = await db.from("media_reviews").select("file_hash").eq("workspace_id", ws).eq("asset_id", a.id)
    .eq("storage_path", a.storage_path ?? "").limit(1);
  if (error) {
    if (missingTable(error)) return "unavailable";
    throw new Error("Não foi possível conferir a revisão da imagem. Tente de novo.");
  }
  const reviewed = (data as { file_hash: string }[] | null)?.[0]?.file_hash;
  return reviewed && reviewed === await fileHash(db, a.storage_path ?? "") ? "reviewed" : "pending";
}

/** Para quem já fixa o hash do arquivo (anúncio): basta existir a conferência daquele mesmo conteúdo. */
export async function reviewedHash(db: SupabaseClient, ws: string, assetId: string, hash: string): Promise<MediaState> {
  const { data, error } = await db.from("media_reviews").select("asset_id").eq("workspace_id", ws).eq("asset_id", assetId)
    .eq("file_hash", hash).limit(1);
  if (error) {
    if (missingTable(error)) return "unavailable";
    throw new Error("Não foi possível conferir a revisão da imagem. Tente de novo.");
  }
  return data?.length ? "reviewed" : "pending";
}

/** `admin` grava: o papel de quem confere é validado por quem chama. Todos os itens são obrigatórios. */
export async function recordMediaReview(admin: SupabaseClient, ws: string, a: Asset, userId: string, checked: string[]) {
  if (!MEDIA_KINDS.includes(a.kind) || !a.storage_path) return { error: "Esta peça não tem arquivo para conferir." };
  if (!Object.keys(MEDIA_CHECKS).every((k) => checked.includes(k))) return { error: "Confirme todos os itens da conferência." };
  const hash = await fileHash(admin, a.storage_path);
  if (!hash) return { error: "Não foi possível ler o arquivo para registrar a revisão." };
  // Arquivo regravado no mesmo caminho: a nova conferência substitui a anterior.
  const { error } = await admin.from("media_reviews").upsert({
    workspace_id: ws, asset_id: a.id, storage_path: a.storage_path, file_hash: hash, reviewed_by: userId, checklist: Object.keys(MEDIA_CHECKS),
  }, { onConflict: "workspace_id,asset_id,storage_path" });
  if (error) return { error: missingTable(error) ? "Aplique a migração 0063 para registrar a revisão." : "Não foi possível registrar a revisão." };
  return { ok: true as const };
}
