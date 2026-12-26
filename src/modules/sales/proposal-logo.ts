/**
 * O logo por endereço externo pode mudar depois da publicação: o servidor guarda uma cópia no catálogo,
 * que a publicação congela (migração 0053). Melhor esforço: nunca impede publicar.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { safeFetch } from "@/modules/radar/net";
import { storagePath } from "./files";
import { convertImage, pdfImage } from "./pdf-image";

export async function copyExternalLogo(connect: () => SupabaseClient, ws: string, versionId: string, url: unknown,
  fetch: (url: string) => Promise<Uint8Array> = async (u) => {
    const r = await safeFetch(u, { timeoutMs: 5000, maxBytes: 2_000_000 });
    if (r.status !== 200) throw new Error(`Logo respondeu ${r.status}`);
    return r.body;
  }) {
  if (typeof url !== "string" || !url.startsWith("https://")) return;
  try {
    const admin = connect();
    const bytes = await fetch(url);
    // Só o que o PDF sabe embutir: PNG ou JPEG como estão; WebP e os demais são convertidos.
    const file = pdfImage(bytes) ? { bytes, mime: bytes[0] === 0xff ? "image/jpeg" as const : "image/png" as const } : await convertImage(bytes);
    if (!file) return;
    const { mime } = file;
    const path = storagePath(ws, "brand", "proposta", mime);
    const { error } = await admin.storage.from("catalog").upload(path, file.bytes, { contentType: mime });
    if (error) throw new Error(error.message);
    // Sem a migração 0053 a coluna não existe e nada muda.
    await admin.from("quote_versions").update({ public_assets: { logo_copy: path } }).eq("workspace_id", ws).eq("id", versionId).eq("status", "draft");
  } catch (e) {
    console.error("cópia do logo da proposta", e instanceof Error ? e.message : e);
  }
}
