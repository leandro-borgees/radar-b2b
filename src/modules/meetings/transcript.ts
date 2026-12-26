/** Leitura de transcrições fornecidas (texto, SRT ou VTT) e reconhecimento de áudio. Sem interpretar o conteúdo. */
export type Segment = { at: string | null; speaker: string | null; text: string; unclear: boolean };
export const MAX_CHARS = 200_000;
const UNCLEAR = /\[?\(?\b(inaud[ií]vel|incompreens[ií]vel|ininteligível)\b\)?\]?|\?\?\?|\(\?\)/i;
export const isUnclear = (text: string) => UNCLEAR.test(text);

const TIME = String.raw`(\d{1,2}:\d{2}(?::\d{2})?)(?:[.,]\d+)?`;
const CUE = new RegExp(`^${TIME}\\s*-->`);
const LINE = new RegExp(`^(?:\\[?\\(?${TIME}\\)?\\]?\\s*[-–]?\\s*)?(?:([\\p{L}][\\p{L} .'’-]{0,40}):\\s+)?(.*)$`, "u");

export function parseTranscript(input: string): Segment[] {
  if (input.length > MAX_CHARS) throw new Error("Transcrição acima de 200 mil caracteres. Divida em partes.");
  if (input.includes("\u0000")) throw new Error("O arquivo não é um texto.");
  const out: Segment[] = [];
  let cue: string | null = null;
  for (const raw of input.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === "WEBVTT" || /^\d+$/.test(line)) continue;
    const c = CUE.exec(line);
    if (c) { cue = c[1]; continue; }
    const m = LINE.exec(line.replace(/^<v ([^>]+)>/, "$1: ").replace(/<\/?[^>]+>/g, ""))!;
    const at = m[1] ?? cue, speaker = m[2]?.trim() ?? null;
    let text = m[3].trim();
    cue = null;
    for (; text; text = text.slice(1000)) out.push({ at, speaker, text: text.slice(0, 1000), unclear: isUnclear(text.slice(0, 1000)) });
    if (out.length > 3000) throw new Error("Transcrição com falas demais. Divida em partes.");
  }
  if (!out.length) throw new Error("A transcrição está vazia.");
  return out;
}

export const flatten = (segments: Segment[]) =>
  segments.map((s) => `${s.at ? `[${s.at}] ` : ""}${s.speaker ? `${s.speaker}: ` : ""}${s.text}`).join("\n");

export const AUDIO = { "audio/mpeg": "mp3", "audio/wav": "wav", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/webm": "webm" } as const;
export type AudioMime = keyof typeof AUDIO;
export const MAX_AUDIO = 25 * 1024 * 1024;

/** Tipo pelos primeiros bytes; nome e Content-Type enviados não valem. */
export function sniffAudio(b: Uint8Array): AudioMime | null {
  const at = (offset: number, sig: string) => [...sig].every((c, i) => b[offset + i] === c.charCodeAt(0));
  if (at(0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && b[1] !== 0xfe && b.length > 3)) return "audio/mpeg";
  if (at(0, "RIFF") && at(8, "WAVE")) return "audio/wav";
  if (at(4, "ftyp")) return "audio/mp4";
  if (at(0, "OggS")) return "audio/ogg";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "audio/webm";
  return null;
}

/** Duração declarada pelo próprio arquivo (WAV e M4A/MP4). Nos demais formatos, null: não se estima por tamanho. */
export function audioSeconds(bytes: Uint8Array, mime: AudioMime): number | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let seconds = 0;
  if (mime === "audio/wav") {
    let rate = 0;
    for (let at = 12; at + 8 <= b.length;) {
      const id = b.toString("latin1", at, at + 4), size = b.readUInt32LE(at + 4);
      if (id === "fmt " && at + 20 <= b.length) rate = b.readUInt32LE(at + 16);
      if (id === "data" && rate) seconds = Math.min(size, b.length - at - 8) / rate;
      at += 8 + size + (size % 2);
    }
  } else if (mime === "audio/mp4") {
    const at = b.indexOf("mvhd", 0, "latin1");
    const long = at >= 0 && b[at + 4] === 1;
    if (at >= 0 && at + (long ? 36 : 24) <= b.length) {
      const scale = b.readUInt32BE(at + (long ? 24 : 16));
      const length = long ? Number(b.readBigUInt64BE(at + 28)) : b.readUInt32BE(at + 20);
      if (scale && length !== 0xffffffff) seconds = length / scale;
    }
  }
  // Mais de um dia é cabeçalho quebrado.
  return seconds > 0 && seconds < 86_400 ? Math.ceil(seconds) : null;
}
