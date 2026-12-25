/** CNPJ numérico e alfanumérico (emitido desde 2026): mesma conta, valor do caractere = ASCII - 48. */
export function isValidCnpj(c: string): boolean {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false;
  const digit = (size: number) => {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += (c.charCodeAt(i) - 48) * (((size - 1 - i) % 8) + 2);
    return sum % 11 < 2 ? 0 : 11 - (sum % 11);
  };
  return digit(12) === Number(c[12]) && digit(13) === Number(c[13]);
}

/** O cadastro de empresas (upsertCompany e o banco) ainda só aceita 14 dígitos. */
export const canRegister = (cnpj: string) => /^\d{14}$/.test(cnpj);

export const formatCnpj = (c: string) => c.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, "$1.$2.$3/$4-$5");

/** Lista colada: um por linha ou separados por espaço, vírgula ou ponto e vírgula. CPF é recusado aqui. */
export function parseCnpjList(text: string) {
  const valid = new Set<string>(), invalid: string[] = [];
  for (const piece of text.split(/[\s,;]+/)) {
    if (!piece) continue;
    const c = piece.toUpperCase().replace(/[./-]/g, "");
    if (isValidCnpj(c)) valid.add(c);
    else invalid.push(piece);
  }
  return { valid: [...valid], invalid };
}
