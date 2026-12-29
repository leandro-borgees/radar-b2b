/** Logo e fotos do PDF dos materiais: só arquivos do catálogo da própria operação, nunca endereço externo. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadPdfImage, omittedNote, type PdfImage } from "@/modules/sales/pdf-image";
import { renderPdf } from "./pdf";
import type { MaterialContent } from "./templates";

export type LoadImage = (path: string) => Promise<Uint8Array | null>;
const MAX_IMAGES = 30, BUDGET = 3_000_000;

const fromStorage = (db: SupabaseClient): LoadImage => async (path) => {
  const { data } = await db.storage.from("catalog").download(path);
  return data ? new Uint8Array(await data.arrayBuffer()) : null;
};

/** Imagem ausente, quebrada ou fora dos limites fica de fora, e o próprio PDF diz quantas ficaram. */
export async function materialPdf(db: SupabaseClient, ws: string, content: MaterialContent, load: LoadImage = fromStorage(db)) {
  const seen = new Map<string, Promise<PdfImage | null>>();
  const picture = (path: string | null | undefined) => {
    if (!path || !path.startsWith(`${ws}/`) || path.includes("..")) return Promise.resolve(null);
    if (!seen.has(path) && seen.size < MAX_IMAGES) seen.set(path, load(path).then((b) => (b ? loadPdfImage(b) : null)).catch(() => null));
    return seen.get(path) ?? Promise.resolve(null);
  };
  const logo = await picture(content.logo);
  const images = await Promise.all(content.sections.map((s) => Promise.all(s.items.map((item) => picture(content.photos?.[item])))));
  // A resposta do servidor tem limite de tamanho: o que não couber fica de fora, o logo primeiro a entrar.
  const fits = new Map<PdfImage, boolean>();
  let left = BUDGET;
  const within = (image: PdfImage | null) => {
    if (!image) return null;
    if (!fits.has(image)) {
      const size = image.data.length + (image.mask?.length ?? 0);
      fits.set(image, size <= left);
      if (size <= left) left -= size;
    }
    return fits.get(image) ? image : null;
  };
  const kept = { logo: within(logo), images: images.map((s) => s.map(within)) };
  // Cada arquivo conta uma vez, mesmo citado em vários itens.
  const missing = new Set<string>();
  if (content.logo && !kept.logo) missing.add(content.logo);
  content.sections.forEach((s, at) => s.items.forEach((item, n) => {
    const path = content.photos?.[item];
    if (path && !kept.images[at][n]) missing.add(path);
  }));
  const notes = missing.size ? [...content.notes, omittedNote(missing.size)] : content.notes;
  return renderPdf({ ...content, notes }, { links: true, ...kept });
}
