/** Mensagens de abordagem por contexto. Funções puras. Sem fato comprovado, não se presume nada. */
export const APPROACH_MAX = 1000;
/** Padrão da feira: só vale quando a participação está comprovada. */
export const DEFAULT_APPROACH =
  "Olá! Sou da {minha_empresa}. Vi que a {empresa} participa da {feira}. Fazemos brindes personalizados para eventos. Posso enviar algumas opções?";
export const NEUTRAL_APPROACH =
  "Olá! Sou da {minha_empresa}. Fazemos brindes personalizados para empresas. Faz sentido para a {empresa} receber algumas opções?";

export function renderApproach(template: string | null | undefined,
  v: { company: string; event: string | null | undefined; workspace: string }) {
  let text = template?.trim() || DEFAULT_APPROACH;
  // Sem evento, qualquer texto que cite {feira} presumiria uma participação.
  if (!v.event && text.includes("{feira}")) text = NEUTRAL_APPROACH;
  const values = { empresa: v.company, feira: v.event ?? "", minha_empresa: v.workspace };
  // Uma passada só, com função: nomes com "$" ou "{...}" entram como estão.
  return text.replace(/\{(empresa|feira|minha_empresa)\}/g, (_, key: keyof typeof values) => values[key]);
}

export type ApproachKind = "fair" | "inauguration" | "inbound" | "proposal" | "repurchase" | "onboarding" | "real_estate" | "agency" | "neutral";
export type ApproachInput = {
  company: string; workspace: string;
  /** Preencher só com participação comprovada (evidência ou verificação). */
  event?: { name: string; evidence: string; template?: string | null } | null;
  /** Sinal confirmado (fact_level = confirmed) ligado à oportunidade. */
  confirmedSignal?: { kind: string; evidence: string } | null;
  inbound?: boolean;
  purpose?: "proposal" | "repurchase" | "partner";
  segment?: string | null;
  department?: string | null;
};
export type Approach = { kind: ApproachKind; label: string; evidence: string; text: string };

const fold = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const TEMPLATES: Record<ApproachKind, [label: string, template: string]> = {
  fair: ["Feira: kits de estande", "Olá! Sou da {minha_empresa}. Vi que a {empresa} participa da {feira}. Montamos kits de estande com brindes personalizados. Posso enviar algumas opções?"],
  inauguration: ["Inauguração: brindes de abertura", "Olá! Sou da {minha_empresa}. Soube da inauguração da {empresa} e fazemos brindes de abertura personalizados. Posso enviar algumas ideias?"],
  inbound: ["Resposta a contato recebido", "Olá! Sou da {minha_empresa}. Recebemos seu contato em nome da {empresa}. Para montar as opções: qual produto, quantidade e data você tem em mente?"],
  proposal: ["Acompanhamento de proposta", "Olá! Sou da {minha_empresa}. Sobre a proposta para a {empresa}: ficou alguma dúvida ou ajuste a fazer?"],
  repurchase: ["Recompra", "Olá! Sou da {minha_empresa}. A {empresa} já comprou conosco: há alguma nova ação em que os brindes possam ajudar?"],
  onboarding: ["RH: kits de onboarding", "Olá! Sou da {minha_empresa}. Montamos kits de boas-vindas para novos colaboradores. Faz sentido para o RH da {empresa} conhecer opções de onboarding?"],
  real_estate: ["Imobiliária: kits para compradores", "Olá! Sou da {minha_empresa}. Montamos kits de entrega para compradores de imóveis. Faz sentido para a {empresa} conhecer algumas opções?"],
  agency: ["Agência: parceria", "Olá! Sou da {minha_empresa}. Fornecemos brindes personalizados para agências atenderem seus clientes. Podemos conversar sobre uma parceria com a {empresa}?"],
  neutral: ["Apresentação sem fato específico", NEUTRAL_APPROACH],
};

export function contextualApproach(i: ApproachInput): Approach {
  const segment = fold(i.segment);
  const pick = (): [ApproachKind, string, string?] => {
    if (i.purpose === "proposal") return ["proposal", "Há proposta em andamento nesta oportunidade."];
    if (i.purpose === "repurchase") return ["repurchase", "Cadência de recompra escolhida pelo operador."];
    if (i.inbound) return ["inbound", "O contato partiu do cliente."];
    if (i.confirmedSignal?.kind === "inauguration") return ["inauguration", i.confirmedSignal.evidence];
    if (i.event) return ["fair", i.event.evidence, i.event.template?.trim() || undefined];
    if (i.purpose === "partner" || /agencia|publicidade/.test(segment)) {
      return ["agency", i.segment ? `Segmento cadastrado: ${i.segment}.` : "Cadência de parceria escolhida pelo operador."];
    }
    if (/imobili|incorpora/.test(segment)) return ["real_estate", `Segmento cadastrado: ${i.segment}.`];
    if (i.department === "rh") return ["onboarding", "Contato cadastrado no RH."];
    return ["neutral", "Nenhum fato comprovado sobre a ocasião."];
  };
  const [kind, evidence, custom] = pick();
  return {
    kind, label: TEMPLATES[kind][0], evidence,
    text: renderApproach(custom ?? TEMPLATES[kind][1], { company: i.company, event: i.event?.name, workspace: i.workspace }),
  };
}
