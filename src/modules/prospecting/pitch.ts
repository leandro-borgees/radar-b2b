/** Argumento, opções de produto e mensagem sugerida por segmento — texto do documento de estratégia (seções 5 e 8). */
export type Pitch = { argument: string; options: [string, string, string]; message: (companyName: string) => string };

export const PITCHES: Record<string, Pitch> = {
  "Eventos e brindes corporativos": {
    argument: "Fornecedor confiável para projetos de clientes",
    options: ["Brinde unitário", "Kit campanha", "Pacote recorrente"],
    message: (name) => `Olá, ${name}! Somos fornecedores de brindes personalizados para eventos e campanhas. Gostaria de apresentar nossa empresa como alternativa de fornecimento para os projetos de vocês. Posso compartilhar algumas opções?`,
  },
  "Indústrias": {
    argument: "Material útil para SIPAT e campanhas internas",
    options: ["Econômico", "Intermediário", "Premium"],
    message: (name) => `Olá, ${name}! Tudo bem? Trabalhamos com brindes personalizados para ações internas, SIPAT e campanhas corporativas. Vocês já contam com fornecedor para esse tipo de iniciativa?`,
  },
  "Tecnologia": {
    argument: "Experiência de integração e marca empregadora",
    options: ["Kit básico", "Kit boas-vindas", "Kit executivo"],
    message: (name) => `Olá, ${name}! Desenvolvemos kits corporativos personalizados para integração de colaboradores e eventos internos. Vocês utilizam kits de boas-vindas atualmente?`,
  },
  "Construtoras": {
    argument: "Experiência de entrega de chaves",
    options: ["Chaveiro", "Caixa com itens", "Kit premium"],
    message: (name) => `Olá, ${name}! Trabalhamos com kits personalizados para entrega de chaves e relacionamento com clientes. Vocês costumam oferecer presentes na entrega dos imóveis?`,
  },
  "Redes de franquias": {
    argument: "Padronização de marca em várias unidades",
    options: ["Ação local", "Lote regional", "Lote nacional"],
    message: (name) => `Olá, ${name}! Personalizamos brindes para campanhas de rede e inaugurações, com padronização de marca. Existe alguma ação planejada para as unidades nos próximos meses?`,
  },
};

export function pitchFor(segment: string | null): Pitch | null {
  return segment ? (PITCHES[segment] ?? null) : null;
}
