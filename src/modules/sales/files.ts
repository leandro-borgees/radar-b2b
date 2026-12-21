/** Tipo real do arquivo pelos primeiros bytes. Nome e Content-Type enviados são ignorados. */
export type Mime = "image/png" | "image/jpeg" | "image/webp" | "application/pdf";
export const EXT: Record<Mime, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "application/pdf": "pdf" };
export const IMAGE_MIMES: Mime[] = ["image/png", "image/jpeg", "image/webp"];
export const ALL_MIMES: Mime[] = [...IMAGE_MIMES, "application/pdf"];
export const MB = 1024 * 1024;

export function sniff(b: Uint8Array): Mime | null {
  const at = (offset: number, sig: number[]) => sig.every((v, i) => b[offset + i] === v);
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (at(0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return "image/webp";
  if (at(0, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  return null;
}

export type Upload = { bytes: Uint8Array; mime: Mime; size: number; name: string };

/** Valida tamanho e tipo. Retorna mensagem de erro em vez de lançar. */
export async function readUpload(file: File, maxBytes: number, allowed: Mime[] = ALL_MIMES): Promise<Upload | { error: string }> {
  if (!file.size) return { error: "Arquivo vazio." };
  if (file.size > maxBytes) return { error: `Arquivo acima de ${Math.floor(maxBytes / MB)} MB.` };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniff(bytes);
  if (!mime || !allowed.includes(mime)) {
    return { error: allowed.includes("application/pdf") ? "Envie PNG, JPG, WEBP ou PDF." : "Envie PNG, JPG ou WEBP." };
  }
  return { bytes, mime, size: file.size, name: safeName(file.name, mime) };
}

export const safeName = (raw: string, mime: Mime) => raw.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(-120) || `arquivo.${EXT[mime]}`;

/** O primeiro segmento é sempre o workspace; o nome do usuário nunca entra no caminho. */
export const storagePath = (workspaceId: string, folder: string, ownerId: string, mime: Mime, id: string = crypto.randomUUID()) =>
  `${workspaceId}/${folder}/${ownerId}/${id}.${EXT[mime]}`;
