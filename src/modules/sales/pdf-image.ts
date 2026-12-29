/**
 * Imagem para o PDF. `pdfImage` não usa biblioteca: JPEG entra como está; PNG de 8 bits sem entrelaçamento é
 * reaproveitado ou, com transparência, separado em cor e máscara. `loadPdfImage` converte antes, com `sharp`, o que
 * ele não lê (WebP, GIF, TIFF, AVIF, PNG entrelaçado ou de 16 bits, JPEG CMYK) ou o que é grande demais.
 * Arquivo quebrado ou fora dos limites vira null: quem monta o PDF avisa que a imagem ficou de fora.
 */
import { deflateSync, inflateSync } from "node:zlib";

export type PdfImage = {
  width: number; height: number; dict: string; data: Buffer;
  /** Máscara de transparência (tons de cinza, mesmo tamanho). */
  mask?: Buffer;
  /** Orientação EXIF (1 a 8). */
  turn?: number;
};

const MAX_PIXELS = 16_000_000, MAX_DECODED = 4_000_000;
/** Entrada maior que isto não é processada; saída nativa acima de `KEEP` é reduzida. */
const MAX_INPUT = 12_000_000, KEEP = 300_000, SIDE = 1000, PARALLEL = 4;

/** Só imagem de pixels reconhecida pelos primeiros bytes; SVG e o resto nunca chegam ao conversor. */
function known(b: Buffer) {
  const at = (from: number, to: number) => b.toString("latin1", from, to);
  return (b[0] === 0xff && b[1] === 0xd8) || b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
    || (at(0, 4) === "RIFF" && at(8, 12) === "WEBP") || /^GIF8[79]a/.test(at(0, 6))
    || at(0, 4) === "II*\0" || at(0, 4) === "MM\0*" || (at(4, 8) === "ftyp" && /^avi[fs]$/.test(at(8, 12)));
}

let running = 0;
const waiting: (() => void)[] = [];
/** A rota do PDF é pública: poucas conversões por vez no mesmo processo. */
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= PARALLEL) await new Promise<void>((go) => waiting.push(go));
  else running++;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** Primeiro quadro em sRGB de 8 bits, na orientação certa: JPEG, ou PNG quando há transparência. */
export async function convertImage(bytes: Uint8Array): Promise<{ bytes: Buffer; mime: "image/jpeg" | "image/png" } | null> {
  const b = Buffer.from(bytes);
  if (b.length > MAX_INPUT || !known(b)) return null;
  return slot(async () => {
    try {
      const sharp = (await import("sharp")).default;
      const open = () => sharp(b, { limitInputPixels: MAX_PIXELS });
      const alpha = (await open().metadata()).hasAlpha;
      const image = open().rotate().resize({ width: SIDE, height: SIDE, fit: "inside", withoutEnlargement: true }).toColourspace("srgb");
      return alpha
        ? { bytes: await image.png({ progressive: false }).toBuffer(), mime: "image/png" as const }
        : { bytes: await image.jpeg({ quality: 80 }).toBuffer(), mime: "image/jpeg" as const };
    } catch {
      return null;
    }
  });
}

const weight = (i: PdfImage) => i.data.length + (i.mask?.length ?? 0);

/** O que o PDF consegue embutir: o arquivo como está quando serve e é leve; senão, convertido. */
export async function loadPdfImage(bytes: Uint8Array): Promise<PdfImage | null> {
  const native = bytes.length <= MAX_INPUT ? pdfImage(bytes) : null;
  if (native && weight(native) <= KEEP) return native;
  const converted = await convertImage(bytes);
  const small = converted && pdfImage(converted.bytes);
  return small && (!native || weight(small) < weight(native)) ? small : native;
}

/** Frase única para o PDF quando alguma imagem não entrou. */
export const omittedNote = (count: number) =>
  `${count === 1 ? "Uma imagem não pôde ser incluída" : `${count} imagens não puderam ser incluídas`} neste PDF. Peça o arquivo ou veja a versão online.`;

export function pdfImage(bytes: Uint8Array): PdfImage | null {
  try {
    const b = Buffer.from(bytes);
    if (b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
    if (b.length > 8 && b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return png(b);
    return null;
  } catch {
    return null;
  }
}

function jpeg(b: Buffer): PdfImage | null {
  let turn = 1, at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) { at++; continue; }
    const size = b.readUInt16BE(at + 2);
    if (marker === 0xe1 && b.toString("latin1", at + 4, at + 8) === "Exif") turn = orientation(b.subarray(at + 10, at + 2 + size));
    // SOF0, SOF1 e SOF2 (progressivo); os demais o leitor de PDF não garante.
    if (marker >= 0xc0 && marker <= 0xc2) {
      const height = b.readUInt16BE(at + 5), width = b.readUInt16BE(at + 7), parts = b[at + 9];
      if (b[at + 4] !== 8 || (parts !== 1 && parts !== 3) || !width || !height || width * height > MAX_PIXELS) return null;
      // Sem o marcador de fim o arquivo está cortado.
      if (b.lastIndexOf(Buffer.from([0xff, 0xd9])) < at) return null;
      return { width, height, turn, data: b, dict: `/ColorSpace /${parts === 1 ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 /Filter /DCTDecode` };
    }
    at += 2 + size;
  }
  return null;
}

function orientation(tiff: Buffer): number {
  try {
    const le = tiff.toString("latin1", 0, 2) === "II";
    const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
    const ifd = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
    for (let i = 0, n = u16(ifd); i < n; i++) {
      const entry = ifd + 2 + i * 12;
      if (u16(entry) === 0x0112) return u16(entry + 8);
    }
  } catch { /* EXIF incompleto: imagem como está */ }
  return 1;
}

function png(b: Buffer): PdfImage | null {
  let width = 0, height = 0, depth = 0, type = -1, palette: Buffer | null = null, alphas: Buffer | null = null;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= b.length;) {
    const size = b.readUInt32BE(at), name = b.toString("latin1", at + 4, at + 8), body = b.subarray(at + 8, at + 8 + size);
    if (name === "IHDR") {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]; type = body[9];
      if (body[12] !== 0) return null;
    } else if (name === "PLTE") palette = body;
    else if (name === "tRNS") alphas = body;
    else if (name === "IDAT") idat.push(body);
    else if (name === "IEND") break;
    at += 12 + size;
  }
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (depth !== 8 || !channels || !width || !height || width * height > MAX_DECODED || (type === 3 && !palette)) return null;
  const packed = Buffer.concat(idat), row = width * channels;
  const raw = inflateSync(packed, { maxOutputLength: (row + 1) * height });
  if (raw.length !== (row + 1) * height) return null;
  for (let y = 0; y < height; y++) if (raw[y * (row + 1)] > 4) return null;

  const predictor = (colors: number) => `/BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent 8 /Columns ${width} >>`;
  if (type === 0 || type === 2) return { width, height, data: packed, dict: `/ColorSpace /${type ? "DeviceRGB" : "DeviceGray"} ${predictor(channels)}` };
  if (type === 3 && !alphas) {
    return { width, height, data: packed, dict: `/ColorSpace [/Indexed /DeviceRGB ${palette!.length / 3 - 1} <${palette!.toString("hex")}>] ${predictor(1)}` };
  }

  const pixels = unfilter(raw, row, height, channels);
  const colors = type === 4 ? 1 : 3;
  const color = Buffer.alloc(width * height * colors), mask = Buffer.alloc(width * height);
  for (let i = 0; i < width * height; i++) {
    const p = i * channels;
    if (type === 3) {
      palette!.copy(color, i * 3, pixels[p] * 3, pixels[p] * 3 + 3);
      mask[i] = alphas![pixels[p]] ?? 255;
    } else {
      pixels.copy(color, i * colors, p, p + colors);
      mask[i] = pixels[p + colors];
    }
  }
  return {
    width, height, data: deflateSync(color), mask: deflateSync(mask),
    dict: `/ColorSpace /${colors === 1 ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 /Filter /FlateDecode`,
  };
}

/** Desfaz os filtros de linha do PNG (RFC 2083, seção 6). */
function unfilter(raw: Buffer, row: number, height: number, bpp: number) {
  const out = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const at = y * row + x;
      const a = x >= bpp ? out[at - bpp] : 0, b = y ? out[at - row] : 0, c = y && x >= bpp ? out[at - row - bpp] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[at] = (raw[y * (row + 1) + 1 + x] + add) & 255;
    }
  }
  return out;
}
