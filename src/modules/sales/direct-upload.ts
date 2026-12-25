/**
 * Envio direto: o navegador manda o arquivo ao Supabase Storage com uma URL assinada, sem passar
 * pelo servidor (a Vercel recusa corpos acima de 4,5 MB). O servidor escolhe o caminho, e só depois
 * do envio confere o tipo real e o tamanho pelo próprio arquivo gravado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { EXT, MB, sniff, storagePath, type Mime } from "./files";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const isUuid = (value: string) => new RegExp(`^${UUID}$`).test(value);
const BY_EXT: Record<string, Mime> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", pdf: "application/pdf" };

/** Caminho gerado por storagePath. Sem `ownerId`, aceita qualquer UUID nessa posição. */
export function isUploadPath(path: string, workspaceId: string, folder: string, ownerId?: string) {
  if (!isUuid(workspaceId) || (ownerId !== undefined && !isUuid(ownerId)) || !/^[a-z-]+$/.test(folder)) return false;
  return new RegExp(`^${workspaceId}/${folder}/${ownerId ?? UUID}/${UUID}\\.(png|jpg|webp|pdf)$`).test(path);
}

export type Signed = { path: string; token: string } | { error: string };

export async function signUpload(db: SupabaseClient, o: {
  workspaceId: string; folder: string; ownerId: string; type: string; size: number; maxBytes: number; allowed: Mime[];
}): Promise<Signed> {
  const mime = (o.allowed as string[]).includes(o.type) ? (o.type as Mime) : null;
  if (!mime) return { error: o.allowed.includes("application/pdf") ? "Envie PNG, JPG, WEBP ou PDF." : "Envie PNG, JPG ou WEBP." };
  if (!(o.size > 0)) return { error: "Arquivo vazio." };
  if (o.size > o.maxBytes) return { error: `Arquivo acima de ${Math.floor(o.maxBytes / MB)} MB.` };
  const path = storagePath(o.workspaceId, o.folder, o.ownerId, mime);
  const { data, error } = await db.storage.from("private-files").createSignedUploadUrl(path);
  if (error || !data) return { error: "Não foi possível preparar o envio." };
  return { path, token: data.token };
}

async function readHead(res: Response, n = 16) {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const bytes: number[] = [];
  while (bytes.length < n) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes.push(...value.slice(0, n - bytes.length));
  }
  // Sem await: dentro do Next o corpo é duplicado e o cancelamento de uma das cópias nunca resolve.
  void reader.cancel().catch(() => undefined);
  return Uint8Array.from(bytes);
}

/** Confere o arquivo já gravado. Arquivo inválido é apagado. */
export async function inspectUpload(db: SupabaseClient, path: string, maxBytes: number): Promise<{ mime: Mime; size: number } | { error: string }> {
  const bucket = db.storage.from("private-files");
  const missing = { error: "Arquivo não encontrado. Envie de novo." };
  const { data, error } = await bucket.createSignedUrl(path, 60);
  if (error || !data) return missing;
  const res = await fetch(data.signedUrl, { headers: { range: "bytes=0-15" } });
  if (!res.ok) return missing;
  const total = res.headers.get("content-range")?.split("/")[1] ?? res.headers.get("content-length");
  const size = Number(total);
  const mime = sniff(await readHead(res));
  const expected = BY_EXT[path.split(".").pop() ?? ""];
  const reject = async (message: string) => {
    await bucket.remove([path]);
    return { error: message };
  };
  if (!(size > 0)) return reject("Arquivo vazio.");
  if (size > maxBytes) return reject(`Arquivo acima de ${Math.floor(maxBytes / MB)} MB.`);
  if (!mime || mime !== expected) return reject("O arquivo não é do tipo informado.");
  return { mime, size };
}

export const extensionOf = (mime: Mime) => EXT[mime];
