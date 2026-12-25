/** Mensagem de abordagem por feira. Funções puras. */
export const APPROACH_MAX = 1000;
export const DEFAULT_APPROACH =
  "Olá! Sou da {minha_empresa}. Vi que a {empresa} participa da {feira}. Fazemos brindes personalizados para eventos. Posso enviar algumas opções?";

export function renderApproach(template: string | null | undefined,
  v: { company: string; event: string | null | undefined; workspace: string }) {
  const values = { empresa: v.company, feira: v.event || "feira do setor", minha_empresa: v.workspace };
  // Uma passada só, com função: nomes com "$" ou "{...}" entram como estão.
  return (template?.trim() || DEFAULT_APPROACH)
    .replace(/\{(empresa|feira|minha_empresa)\}/g, (_, key: keyof typeof values) => values[key]);
}
