/**
 * Conteúdo lido de e-mails e documentos. É dado de terceiros, não confiável: vira só texto puro,
 * sem caracteres invisíveis e com tamanho limitado. Nunca é interpretado como instrução.
 */
import { decodeEntities } from "@/modules/radar/text";
import { documentKind } from "./documents";

export const TEXT_LIMITS = { body: 20_000, document: 40_000, attachment: 20_000, messageAttachments: 40_000, attachments: 20, parts: 100, depth: 10 };

/** Controles (inclusive NUL, que o banco recusa), marcas de direção e caracteres de largura zero. */
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|[\u{E0000}-\u{E007F}]/gu;

export function cleanText(input: string, max: number) {
  const text = input.toWellFormed().replace(/\r\n?/g, "\n").replace(INVISIBLE, "")
    .replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  // Cortar no meio de um par substituto deixaria o texto inválido.
  return { text: text.slice(0, max).toWellFormed(), truncated: text.length > max };
}

// `[^<>]` mantém o custo linear: e-mail hostil com milhares de "<" não trava o processo.
export const htmlToText = (html: string) => decodeEntities(html
  .replace(/<!--[\s\S]*?(-->|$)/g, " ")
  .replace(/<(script|style|head|template|noscript)\b[\s\S]*?(<\/\1\s*>|$)/gi, " ")
  // Quebra de linha no código-fonte é só espaço; as do texto vêm das marcações.
  .replace(/\s+/g, " ")
  .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d|table|blockquote)\s*>/gi, "\n")
  .replace(/<[^<>]*>/g, " "));

export type MailPart = {
  mimeType?: string; filename?: string; headers?: { name: string; value: string }[];
  body?: { size?: number; data?: string; attachmentId?: string }; parts?: MailPart[];
};
export type Attachment = { name: string; mimeType: string; size: number; textStatus?: TextStatus; text?: string; textTruncated?: boolean };
export type TextStatus = "indexed" | "pending" | "too_big" | "over_limit" | "unsupported" | "unreadable" | "error";

function decode(part: MailPart) {
  const bytes = Buffer.from(part.body?.data ?? "", "base64url");
  const charset = part.headers?.find((h) => h.name.toLowerCase() === "content-type")?.value.match(/charset="?([\w-]+)/i)?.[1];
  try { return new TextDecoder(charset ?? "utf-8").decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

/**
 * Corpo (texto puro de preferência; senão o HTML sem marcação) e os metadados dos anexos.
 * `files` diz onde buscar cada anexo, na mesma ordem; não é gravado.
 */
export function readMail(payload: MailPart | undefined) {
  const plain: string[] = [], html: string[] = [];
  const attachments: Attachment[] = [];
  const files: NonNullable<MailPart["body"]>[] = [];
  let seen = 0, omitted = false;
  const walk = (part: MailPart, depth: number) => {
    if (depth > TEXT_LIMITS.depth || ++seen > TEXT_LIMITS.parts) return;
    const mime = (part.mimeType ?? "").toLowerCase();
    if (part.filename) {
      if (attachments.length < TEXT_LIMITS.attachments) {
        files.push(part.body ?? {});
        attachments.push({ name: cleanText(part.filename, 200).text, mimeType: cleanText(mime, 100).text, size: Number(part.body?.size) || 0 });
      }
      return;
    }
    if (mime === "text/plain" || mime === "text/html") {
      if (part.body?.data) (mime === "text/plain" ? plain : html).push(decode(part));
      // Parte grande demais vem só como referência; não é baixada.
      else if (part.body?.attachmentId) omitted = true;
    }
    for (const child of part.parts ?? []) walk(child, depth + 1);
  };
  if (payload) walk(payload, 0);
  const raw = plain.join("\n").trim() ? plain.join("\n") : htmlToText(html.join("\n").slice(0, TEXT_LIMITS.body * 20));
  const body = cleanText(raw, TEXT_LIMITS.body);
  return { body: body.text, bodyTruncated: body.truncated || omitted, attachments, files };
}

const GOOGLE_DOC = "application/vnd.google-apps.document";
export const isTextDocument = (mime: string) => mime === GOOGLE_DOC || documentKind(mime) !== null;
export const isGoogleDoc = (mime: string) => mime === GOOGLE_DOC;
/** Formatos de documento que o Radar ainda não extrai. */
export const isUnsupportedDocument = (mime: string) =>
  mime === "application/msword" || (mime.includes("wordprocessingml") && !documentKind(mime)) || mime.includes("opendocument.text");
