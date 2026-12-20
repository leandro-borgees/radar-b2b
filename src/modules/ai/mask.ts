/** Minimização antes de enviar a terceiros. Nomes de pessoas não são detectados. */
export function mask(text: string) {
  return text
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu, "[email]")
    .replace(/(?<!\d)\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?!\d)/g, "[documento]")
    .replace(/(?<!\d)\d{3}\.\d{3}\.\d{3}-?\d{2}(?!\d)/g, "[documento]")
    .replace(/(?<![\d/])(?:\+?55[\s.-]?)?(?:\(\d{2}\)[\s.-]?|\d{2}[\s.-]?)?(?:9[\s.-]?)?\d{4}[\s.-]?\d{4}(?![\d/])/g, "[telefone]")
    .replace(/\d{8,}/g, "[numero]");
}
/** Delimita conteúdo externo como dado e impede que ele feche o delimitador. */
export const asData = (text: string) =>
  `<dados_externos>\n${mask(text).replace(/<\/?\s*dados_externos[^>]*>/gi, "[marcador removido]").slice(0, 8000)}\n</dados_externos>`;
/** Sinaliza texto que parece prometer preço, prazo, desconto ou aprovação. */
export const hasCommitment = (text: string) =>
  /R\$\s*\d|\bdesconto de\b|\bgarant(o|imos|ido)\b|\bentregamos (em|até)\b|\b(arte|pre[çc]o|prazo) aprovad[oa]\b|\d+\s*dias? [úu]teis/i.test(text);
