/**
 * Texto de anexos e documentos (TXT, Markdown, DOCX e PDF) usando só o Node. O arquivo é de terceiros:
 * há teto para o que se descompacta e, na dúvida, a resposta é "não foi possível ler", nunca texto quebrado.
 */
import { inflateRawSync, inflateSync } from "node:zlib";
import { decodeEntities } from "@/modules/radar/text";

export const DOCUMENT_LIMITS = { textBytes: 1024 * 1024, binaryBytes: 5 * 1024 * 1024, inflated: 10 * 1024 * 1024, zipEntries: 2000, chars: 200_000 };
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type Kind = "text" | "docx" | "pdf";
/** Anexo costuma chegar como `octet-stream`: aí vale a extensão. O conteúdo é conferido na leitura. */
export function documentKind(mime: string, name = ""): Kind | null {
  if (mime === DOCX_MIME) return "docx";
  if (mime === "application/pdf") return "pdf";
  if (["text/plain", "text/markdown", "text/x-markdown"].includes(mime)) return "text";
  if (mime !== "application/octet-stream" && mime !== "") return null;
  const ext = name.toLowerCase().match(/\.(docx|pdf|txt|md)$/)?.[1];
  return ext === "docx" || ext === "pdf" ? ext : ext ? "text" : null;
}
export const maxBytes = (kind: Kind) => (kind === "text" ? DOCUMENT_LIMITS.textBytes : DOCUMENT_LIMITS.binaryBytes);

/** null = não foi possível ler com segurança. */
export function extractText(bytes: Uint8Array, kind: Kind): string | null {
  if (bytes.length > maxBytes(kind)) return null;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const text = kind === "text" ? plain(bytes) : kind === "docx" ? docx(buffer) : pdf(buffer);
    // Acentos decompostos escapariam da busca e da anonimização.
    return text === null ? null : text.normalize("NFC");
  } catch {
    return null;
  }
}

/** UTF-8 ou UTF-16 marcado; senão Windows-1252, para acento não virar caractere quebrado. */
function plain(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Só `word/document.xml`, localizado pelo índice do ZIP. Os tamanhos declarados não são confiáveis. */
function docx(zip: Buffer) {
  let end = zip.length - 22;
  while (end >= 0 && end > zip.length - 66_000 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50) return null;
  const entries = zip.readUInt16LE(end + 10);
  if (entries > DOCUMENT_LIMITS.zipEntries) return null;
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < entries; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) return null;
    const flags = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28), local = zip.readUInt32LE(at + 42);
    if (zip.toString("utf8", at + 46, at + 46 + nameLength) === "word/document.xml") {
      if (flags & 1 || (method !== 0 && method !== 8)) return null;
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      const xml = method === 8 ? inflateRawSync(data, { maxOutputLength: DOCUMENT_LIMITS.inflated }) : data;
      return wordText(xml.toString("utf8"));
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return null;
}

/** Trechos de um parágrafo são colados (nome partido em dois trechos continua inteiro). */
function wordText(xml: string) {
  let out = "";
  for (const m of xml.matchAll(/<w:t(?:\s[^<>]*)?>([^<]*)<\/w:t>|<\/w:p>|<w:(tab|br|cr)\b[^<>]*>/g)) {
    out += m[1] !== undefined ? decodeEntities(m[1]) : m[2] === "tab" ? " " : "\n";
  }
  return out;
}

/*
 * PDF: leitura deliberadamente restrita. Só fontes simples declaradas em WinAnsi, sem criptografia, sem
 * revisões acumuladas e com conteúdo sem filtro ou em Flate. Fontes compostas (comuns em PDF do Word e
 * do navegador) exigiriam mapear glifos; nesses casos o arquivo inteiro fica como não lido.
 */
function pdf(file: Buffer) {
  const raw = file.toString("latin1");
  if (!raw.startsWith("%PDF-") || /\/Encrypt\b|\/Prev\b/.test(raw)) return null;
  let budget: number = DOCUMENT_LIMITS.inflated;
  const inflate = (data: Buffer) => {
    const out = inflateSync(data, { maxOutputLength: Math.max(1, budget) });
    budget -= out.length;
    return out;
  };
  let structure = "", cursor = 0;
  const contents: string[] = [];
  const marker = /stream\r?\n/g;
  for (let m = marker.exec(raw); m; m = marker.exec(raw)) {
    const between = raw.slice(cursor, m.index);
    const end = raw.indexOf("endstream", marker.lastIndex);
    if (end < 0) return null;
    structure += between;
    const dict = between.slice(between.lastIndexOf(" obj"));
    const data = file.subarray(marker.lastIndex, end);
    cursor = marker.lastIndex = end + "endstream".length;
    if (/\/Subtype\s*\/Image|\/Type\s*\/(XRef|Metadata|EmbeddedFile)|\/Length1\b/.test(dict)) continue;
    const filters = dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/)?.[1].match(/\w+/g) ?? [];
    if (filters.length > 1 || (filters.length && filters[0] !== "FlateDecode") || dict.includes("/DecodeParms")) return null;
    const body = (filters.length ? inflate(data) : data).toString("latin1");
    if (/\/Type\s*\/ObjStm/.test(dict)) structure += body;
    else if (!body.includes("begincmap") && /(^|\s)BT(\s|$)/.test(body)) contents.push(body);
  }
  structure += raw.slice(cursor);
  const count = (re: RegExp) => structure.match(re)?.length ?? 0;
  const fonts = count(/\/BaseFont\b/g);
  if (!fonts || count(/\/WinAnsiEncoding\b/g) < fonts || /\/Differences\b|\/Subtype\s*\/Type[03]\b/.test(structure)) return null;
  const text = contents.map(showText).join("\n");
  // Byte de controle ou posição vazia do WinAnsi: a codificação não é a declarada.
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x81\x8d\x8f\x90\x9d]/.test(text)) return null;
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  // Letras soltas ou blocos sem espaço indicam posicionamento que não foi entendido.
  const loose = words.filter((w) => w.length === 1 && /[^\d\W]/.test(w)).length;
  if ((words.length > 20 && loose / words.length > 0.35) || text.length / words.length > 30) return null;
  return new TextDecoder("windows-1252").decode(Buffer.from(text, "latin1"));
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
const TOKEN = /\s+|%[^\r\n]*|<<|>>|<([0-9A-Fa-f\s]*)>|([+-]?(?:\d+\.?\d*|\.\d+))|\/[^\s/<>()[\]%]*|[[\]]|([A-Za-z'"*][A-Za-z0-9'"*]*)|./y;

/** Operadores de texto de um fluxo de conteúdo. */
function showText(stream: string) {
  // `last` e a lista evitam reler o texto acumulado a cada operador (arquivo hostil tem milhões deles).
  const out: string[] = [];
  let last = "", length = 0, inText = false, lastY: number | null = null;
  let strings: string[] = [], numbers: number[] = [];
  const add = (s: string) => { if (s) { out.push(s); length += s.length; last = s[s.length - 1]; } };
  const space = (s: string) => { if (last && !/\s/.test(last)) add(s); };
  for (let i = 0; i < stream.length && length < DOCUMENT_LIMITS.chars;) {
    if (stream[i] === "(") {
      let depth = 1, value = "";
      for (i++; i < stream.length && depth; i++) {
        let c = stream[i];
        if (c === "\\") {
          const next = stream[++i] ?? "";
          const octal = stream.slice(i, i + 3).match(/^[0-7]{1,3}/)?.[0];
          if (octal) { value += String.fromCharCode(parseInt(octal, 8) & 255); i += octal.length - 1; continue; }
          if (next === "\r" || next === "\n") { if (next === "\r" && stream[i + 1] === "\n") i++; continue; }
          c = ESCAPES[next] ?? next;
        } else if (c === "(") depth++;
        else if (c === ")" && !--depth) continue;
        value += c;
      }
      strings.push(value);
      continue;
    }
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(stream)!;
    i = TOKEN.lastIndex;
    const [token, hex, number, operator] = m;
    if (hex !== undefined) {
      const digits = hex.replace(/\s/g, "");
      strings.push(Buffer.from(digits.length % 2 ? `${digits}0` : digits, "hex").toString("latin1"));
    } else if (number !== undefined) {
      numbers.push(Number(number));
      // Recuo grande dentro de um TJ é um espaço entre palavras.
      if (strings.length && Number(number) < -150) strings.push(" ");
    } else if (operator) {
      if (operator === "BT") inText = true;
      else if (operator === "ET") { inText = false; space("\n"); }
      else if (operator === "ID") { const end = stream.indexOf("EI", i); i = end < 0 ? stream.length : end + 2; }
      else if (inText) {
        if (operator === "Td" || operator === "TD") space(numbers.at(-1) ? "\n" : " ");
        else if (operator === "T*") space("\n");
        else if (operator === "Tm") {
          const y = numbers.at(-1) ?? 0;
          space(lastY !== null && y !== lastY ? "\n" : " ");
          lastY = y;
        } else if (operator === "Tj" || operator === "TJ" || operator === "'" || operator === '"') {
          if (operator === "'" || operator === '"') space("\n");
          add(strings.join(""));
        }
      }
      strings = [];
      numbers = [];
    } else if (token === "[") strings = [];
  }
  return out.join("");
}
