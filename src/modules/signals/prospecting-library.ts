/**
 * Biblioteca de termos de pesquisa das duas frentes comerciais (Prompt Master V2, seções 4 e 5):
 * demanda explícita (pedido de fornecedor/cotação) e sinal antecipado (ocasião futura). Cada
 * template é só um texto de pesquisa para o provedor de busca já configurado (Caminho B) — inclui
 * variantes "site:linkedin.com/posts" como descoberta indexada, nunca acesso direto à plataforma.
 */
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/**
 * "recurring" (pedido do dono, evolução da inteligência comercial): não é pedido de orçamento
 * (explicit) nem ocasião futura ainda sem compra (signal) — é a própria empresa relatando uma compra
 * ou distribuição JÁ FEITA de brindes/kits/presentes, evidência de comportamento de compra passado,
 * nunca de demanda aberta agora. Front só orienta a busca/ranking; a classificação de natureza real
 * de cada sinal é feita em opportunity-nature.ts, não aqui.
 */
export type Front = "explicit" | "signal" | "recurring";
export type Priority = "alta" | "media" | "baixa";
export type LibraryTerm = { id: string; front: Front; category: string; priority: Priority; template: string };

export function resolveTerm(term: Pick<LibraryTerm, "template">, today: string): string {
  const month = MONTHS[Number(today.slice(5, 7)) - 1];
  const year = today.slice(0, 4);
  return term.template.replaceAll("{mes}", month).replaceAll("{ano}", year);
}

/** Seção 4 do Prompt Master V2 — demanda explícita. */
const EXPLICIT: [string, string][] = [
  // brindes_fornecedor
  ["brindes_fornecedor", '"procuro fornecedor de brindes"'],
  ["brindes_fornecedor", '"preciso de brindes personalizados"'],
  ["brindes_fornecedor", '"precisamos de brindes personalizados"'],
  ["brindes_fornecedor", '"busco fornecedor de brindes corporativos"'],
  ["brindes_fornecedor", '"estamos buscando fornecedores de brindes"'],
  ["brindes_fornecedor", '"alguém indica fornecedor de brindes"'],
  ["brindes_fornecedor", '"indicação de brindes corporativos"'],
  ["brindes_fornecedor", '"indicação de fornecedor" "brindes"'],
  ["brindes_fornecedor", '"preciso de uma empresa de brindes"'],
  ["brindes_fornecedor", '"indicação de empresa de brindes"'],
  ["brindes_fornecedor", '"cotação de brindes corporativos"'],
  ["brindes_fornecedor", '"orçamento de brindes personalizados"'],
  ["brindes_fornecedor", '"solicitação de orçamento" "brindes"'],
  ["brindes_fornecedor", '"fornecedor de brindes para evento"'],
  ["brindes_fornecedor", '"preciso de brindes para uma feira"'],
  ["brindes_fornecedor", '"brindes para nossa convenção" "fornecedor"'],
  // kits_personalizados
  ["kits_personalizados", '"procuro fornecedor de kits personalizados"'],
  ["kits_personalizados", '"preciso de kits personalizados"'],
  ["kits_personalizados", '"indicação de fornecedor" "kit onboarding"'],
  ["kits_personalizados", '"busco fornecedor" "kits de boas-vindas"'],
  ["kits_personalizados", '"cotação" "kits corporativos"'],
  ["kits_personalizados", '"precisamos de kits para colaboradores"'],
  ["kits_personalizados", '"procuro fornecedor de itens personalizados"'],
  ["kits_personalizados", '"preciso de produtos personalizados"'],
  ["kits_personalizados", '"alguém indica fornecedor de ecobags"'],
  ["kits_personalizados", '"cotação de ecobags personalizadas"'],
  ["kits_personalizados", '"procuro fornecedor de garrafas personalizadas"'],
  ["kits_personalizados", '"preciso de cadernos personalizados"'],
  ["kits_personalizados", '"fornecedor de kits para evento"'],
  ["kits_personalizados", '"preciso de press kits"'],
  ["kits_personalizados", '"indicação de fornecedor" "press kit"'],
  // embalagens
  ["embalagens", '"procuro fornecedor de embalagens personalizadas"'],
  ["embalagens", '"preciso de caixas personalizadas"'],
  ["embalagens", '"precisamos de embalagens personalizadas"'],
  ["embalagens", '"buscamos fornecedor de embalagens"'],
  ["embalagens", '"indicação de fornecedor" "sacolas personalizadas"'],
  ["embalagens", '"cotação de caixas personalizadas"'],
  ["embalagens", '"orçamento de embalagens personalizadas"'],
  ["embalagens", '"fornecedor de caixas para kits"'],
  ["embalagens", '"preciso de embalagem para lançamento"'],
  ["embalagens", '"fornecedor de embalagens para nossa marca"'],
  ["embalagens", '"estamos cotando embalagens"'],
  ["embalagens", '"preciso de sacolas personalizadas"'],
  // cotacoes
  ["cotacoes", '"buscamos fornecedores" "material promocional"'],
  ["cotacoes", '"estamos cotando" "brindes"'],
  ["cotacoes", '"estamos selecionando fornecedores" "kits"'],
  ["cotacoes", '"alguém tem indicação" "personalizados"'],
  ["cotacoes", '"preciso de fornecedor" "evento"'],
  ["cotacoes", '"chamada para fornecedores" "brindes"'],
  ["cotacoes", '"cotação aberta" "material promocional"'],
  ["cotacoes", '"estou buscando fornecedores" "embalagens"'],
  // presentes_corporativos — ampliação pedida pelo dono (03/01/2027): presentes corporativos e materiais promocionais específicos.
  ["presentes_corporativos", '"procuro fornecedor de presentes corporativos"'],
  ["presentes_corporativos", '"preciso de presentes para clientes VIP"'],
  ["presentes_corporativos", '"cotação de presentes corporativos"'],
  ["presentes_corporativos", '"fornecedor de material promocional para campanha"'],
  ["presentes_corporativos", '"preciso de kits para convenção de vendas"'],
  ["presentes_corporativos", '"fornecedor de brindes para premiação"'],
  // homologacao_fornecedor — ampliação pedida pelo dono (evolução da inteligência LinkedIn): linguagem
  // de quem está ativamente selecionando/qualificando fornecedor, não só pedindo cotação pontual.
  ["homologacao_fornecedor", '"homologação de novos fornecedores" "brindes"'],
  ["homologacao_fornecedor", '"buscamos parceiros para produção de kits"'],
  ["homologacao_fornecedor", '"fornecedores para ação promocional"'],
];

/** Seção 5 do Prompt Master V2 — sinal antecipado, seções A a J. */
const SIGNAL: [string, Priority, string][] = [
  // A. Inaugurações — ALTA
  ["inauguracoes", "alta", '"vamos inaugurar"'],
  ["inauguracoes", "alta", '"inauguração da nossa nova unidade"'],
  ["inauguracoes", "alta", '"em breve nossa nova loja"'],
  ["inauguracoes", "alta", '"preparativos para a inauguração"'],
  ["inauguracoes", "alta", '"contagem regressiva" "inauguração"'],
  ["inauguracoes", "alta", '"nossa próxima unidade"'],
  ["inauguracoes", "alta", '"nova loja" "{mes}"'],
  ["inauguracoes", "alta", '"nova unidade" "{mes}"'],
  ["inauguracoes", "alta", '"abertura da nossa nova loja"'],
  ["inauguracoes", "alta", '"estamos chegando em" "nova unidade"'],
  // B. Feiras — MUITO ALTA
  ["feiras", "alta", '"estaremos expondo"'],
  ["feiras", "alta", '"visite nosso estande"'],
  ["feiras", "alta", '"nosso estande" "{mes}"'],
  ["feiras", "alta", '"presença confirmada" "estande"'],
  ["feiras", "alta", '"preparativos para a feira"'],
  ["feiras", "alta", '"nos encontramos no estande"'],
  ["feiras", "alta", '"pela primeira vez como expositores"'],
  ["feiras", "alta", '"nossa equipe estará presente" "estande"'],
  ["feiras", "alta", '"vamos estar no estande" "{ano}"'],
  ["feiras", "alta", '"nosso stand" "{mes}"'],
  ["feiras", "alta", '"estaremos na feira" "{ano}"'],
  ["feiras", "alta", '"encontre nossa equipe" "estande"'],
  ["feiras", "alta", '"convidamos você a visitar nosso estande"'],
  ["feiras", "alta", 'site:linkedin.com/posts "vamos estar no estande" "{ano}"'],
  ["feiras", "alta", 'site:linkedin.com/posts "nosso estande" "{mes}"'],
  // C. Convenções — MUITO ALTA
  ["convencoes", "alta", '"nossa convenção de vendas"'],
  ["convencoes", "alta", '"preparativos para a convenção"'],
  ["convencoes", "alta", '"convenção comercial" "{ano}"'],
  ["convencoes", "alta", '"kickoff comercial" "{ano}"'],
  ["convencoes", "alta", '"kick off de vendas"'],
  ["convencoes", "alta", '"encontro nacional de vendas"'],
  ["convencoes", "alta", '"encontro de franqueados"'],
  ["convencoes", "alta", '"encontro anual de colaboradores"'],
  ["convencoes", "alta", '"convenção de líderes"'],
  ["convencoes", "alta", '"reunião anual de líderes"'],
  ["convencoes", "alta", '"encontro de lideranças" "{mes}"'],
  ["convencoes", "alta", '"convenção nacional" "{ano}"'],
  ["convencoes", "alta", '"estamos preparando nossa convenção"'],
  ["convencoes", "alta", 'site:linkedin.com/posts "convenção de vendas" "{ano}"'],
  // D. Aniversários — MÉDIA-ALTA
  ["aniversarios", "media", '"completaremos 10 anos"'],
  ["aniversarios", "media", '"completaremos 20 anos"'],
  ["aniversarios", "media", '"completaremos 25 anos"'],
  ["aniversarios", "media", '"completaremos 30 anos"'],
  ["aniversarios", "media", '"completaremos 50 anos"'],
  ["aniversarios", "media", '"vamos celebrar" "anos de empresa"'],
  ["aniversarios", "media", '"ano comemorativo" "{ano}"'],
  ["aniversarios", "media", '"campanha de aniversário" "{ano}"'],
  ["aniversarios", "media", '"preparativos" "aniversário da empresa"'],
  ["aniversarios", "media", '"celebraremos" "anos de história"'],
  ["aniversarios", "media", '"programação comemorativa"'],
  ["aniversarios", "media", '"nosso jubileu"'],
  // E. Lançamentos — ALTA
  ["lancamentos", "alta", '"evento de lançamento"'],
  ["lancamentos", "alta", '"preparativos para o lançamento"'],
  ["lancamentos", "alta", '"vamos lançar" "nova linha"'],
  ["lancamentos", "alta", '"lançamento da nossa nova coleção"'],
  ["lancamentos", "alta", '"lançamento oficial" "{mes}"'],
  ["lancamentos", "alta", '"apresentação da nova coleção"'],
  ["lancamentos", "alta", '"estamos preparando um lançamento"'],
  ["lancamentos", "alta", '"vamos apresentar" "nova coleção"'],
  ["lancamentos", "alta", '"lançamento para a imprensa"'],
  ["lancamentos", "alta", '"nova linha de produtos" "em breve"'],
  // F. Patrocínios — ALTA
  ["patrocinios", "alta", '"seremos patrocinadores"'],
  ["patrocinios", "alta", '"patrocínio confirmado" "{ano}"'],
  ["patrocinios", "alta", '"nossa marca estará presente"'],
  ["patrocinios", "alta", '"estaremos patrocinando"'],
  ["patrocinios", "alta", '"ativação de marca" "{mes}"'],
  ["patrocinios", "alta", '"somos patrocinadores oficiais" "{ano}"'],
  ["patrocinios", "alta", '"preparando nossa ativação"'],
  ["patrocinios", "alta", '"nossa marca vai marcar presença"'],
  ["patrocinios", "alta", 'site:linkedin.com/posts "somos patrocinadores" "{ano}"'],
  // Marketing/RH/vendas e expansão no LinkedIn indexado, fora das seções específicas de feira/convenção.
  ["expansao_linkedin", "alta", 'site:linkedin.com/posts "novo cargo" "gerente de expansão"'],
  ["expansao_linkedin", "alta", 'site:linkedin.com/posts "diretor de marketing" "nova unidade"'],
  ["expansao_linkedin", "media", 'site:linkedin.com/posts "head de RH" "onboarding" "{ano}"'],
  // G. Franquias e expansão — ALTA
  ["franquias", "alta", '"novas unidades previstas" "{ano}"'],
  ["franquias", "alta", '"vamos abrir novas unidades"'],
  ["franquias", "alta", '"nova franquia" "em breve"'],
  ["franquias", "alta", '"próximas inaugurações"'],
  ["franquias", "alta", '"novos franqueados" "{ano}"'],
  ["franquias", "alta", '"unidades em implantação"'],
  ["franquias", "alta", '"primeira unidade" "inauguração"'],
  ["franquias", "alta", '"rede em expansão" "novas lojas"'],
  ["franquias", "alta", '"unidades em fase de implantação"'],
  ["franquias", "alta", 'site:linkedin.com/posts "nova unidade" "expansão" "{ano}"'],
  // H. Fábricas, sedes e CDs — ALTA
  ["fabricas_sedes", "alta", '"inauguração da nossa nova fábrica"'],
  ["fabricas_sedes", "alta", '"novo centro de distribuição" "{ano}"'],
  ["fabricas_sedes", "alta", '"nossa nova sede" "em breve"'],
  ["fabricas_sedes", "alta", '"preparativos para inauguração" "fábrica"'],
  ["fabricas_sedes", "alta", '"nova planta industrial" "inauguração"'],
  ["fabricas_sedes", "alta", '"início das operações" "{mes}"'],
  ["fabricas_sedes", "alta", '"nova unidade industrial" "em breve"'],
  ["fabricas_sedes", "alta", '"mudança para nossa nova sede"'],
  // I. Contratações para novas operações — ALTA
  ["contratacoes", "alta", '"time da nova unidade"'],
  ["contratacoes", "alta", '"equipe da nova loja"'],
  ["contratacoes", "alta", '"contratando para inauguração"'],
  ["contratacoes", "alta", '"vagas para nova unidade"'],
  ["contratacoes", "alta", '"venha fazer parte da nossa nova loja"'],
  ["contratacoes", "alta", '"montando nossa nova equipe"'],
  ["contratacoes", "alta", '"seleção para nova unidade"'],
  ["contratacoes", "alta", '"treinamento da equipe" "inauguração"'],
  ["contratacoes", "alta", '"contratações para nova operação"'],
  ["contratacoes", "alta", 'site:linkedin.com/posts "estamos contratando" "nova unidade"'],
  ["contratacoes", "alta", 'site:linkedin.com/posts "vagas abertas" "expansão" "{ano}"'],
  // J. Experimental
  ["experimental", "baixa", '"início do programa de trainees"'],
  ["experimental", "baixa", '"turma de trainees" "{ano}"'],
  ["experimental", "baixa", '"nova turma de estagiários"'],
  ["experimental", "baixa", '"programa de integração" "{mes}"'],
  ["experimental", "baixa", '"semana de integração"'],
  ["experimental", "baixa", '"SIPAT" "{ano}"'],
  ["experimental", "baixa", '"preparativos para a SIPAT"'],
  ["experimental", "baixa", '"ação dia da mulher"'],
  ["experimental", "baixa", '"campanha dia das mães" "{ano}"'],
  ["experimental", "baixa", '"semana da qualidade"'],
  ["experimental", "baixa", '"premiação dos melhores vendedores"'],
  ["experimental", "baixa", '"encontro de clientes"'],
  ["experimental", "baixa", '"encontro de parceiros"'],
  ["experimental", "baixa", '"programa de visitas à fábrica"'],
  ["experimental", "baixa", '"lançamento da nossa nova marca"'],
  ["experimental", "baixa", '"estamos preparando o rebranding"'],
  ["experimental", "baixa", '"nova turma de embaixadores"'],
  ["experimental", "baixa", '"nossa primeira edição" "festival"'],
  ["experimental", "baixa", '"encontro de distribuidores"'],
  ["experimental", "baixa", '"campanha de reconhecimento"'],
  ["experimental", "baixa", '"programa de boas-vindas"'],
  // K. Incentivo, fidelização e relacionamento — ampliação pedida pelo dono (03/01/2027).
  ["incentivo_relacionamento", "baixa", '"campanha de incentivo" "{ano}"'],
  ["incentivo_relacionamento", "baixa", '"programa de fidelização" "{ano}"'],
  ["incentivo_relacionamento", "baixa", '"premiação dos melhores parceiros"'],
  ["incentivo_relacionamento", "baixa", '"atingimento de metas" "premiação"'],
  ["incentivo_relacionamento", "baixa", '"campanha de relacionamento" "clientes"'],
  ["incentivo_relacionamento", "baixa", '"ação de sustentabilidade" "{ano}"'],
  ["incentivo_relacionamento", "baixa", '"campanha sustentável" "{mes}"'],
  ["incentivo_relacionamento", "baixa", '"evento para parceiros e distribuidores"'],
  // L. Universidade e esporte corporativo — ampliação pedida pelo dono (03/01/2027).
  ["universitario_esportivo", "baixa", '"evento universitário" "patrocínio" "{ano}"'],
  ["universitario_esportivo", "baixa", '"corrida corporativa" "{ano}"'],
  ["universitario_esportivo", "baixa", '"competição esportiva" "equipe da empresa"'],
  ["universitario_esportivo", "baixa", '"nossa equipe vai correr" "{mes}"'],
  ["universitario_esportivo", "baixa", '"visita técnica" "empresa" "{ano}"'],
  // M. Inaugurações setoriais específicas — concessionárias, hospitais, academias, indústrias.
  ["inauguracoes_setoriais", "media", '"inauguração da nova concessionária"'],
  ["inauguracoes_setoriais", "media", '"inauguração do novo hospital"'],
  ["inauguracoes_setoriais", "media", '"inauguração da nova academia"'],
  ["inauguracoes_setoriais", "media", '"inauguração da nova unidade industrial"'],
  // N. RH/endomarketing e relacionamento — ampliação pedida pelo dono (evolução da inteligência LinkedIn):
  // linguagem de quem está preparando a ação, não só o nome do evento em si.
  ["rh_endomarketing_planejamento", "baixa", '"kits de boas-vindas" "{mes}"'],
  ["rh_endomarketing_planejamento", "baixa", '"programa de onboarding" "{ano}"'],
  ["rh_endomarketing_planejamento", "baixa", '"campanha de valorização" "colaboradores"'],
  ["rh_endomarketing_planejamento", "baixa", '"celebração de metas" "{ano}"'],
  ["incentivo_relacionamento", "baixa", '"clube de benefícios" "parceiros"'],
  ["incentivo_relacionamento", "baixa", '"confraternização de final de ano" "{ano}"'],
  ["incentivo_relacionamento", "baixa", '"confraternização corporativa" "{mes}"'],
  // O. Lançamento/marca e influenciadores — ampliação pedida pelo dono (evolução da inteligência LinkedIn).
  ["lancamentos", "baixa", '"ação de relacionamento com clientes" "{ano}"'],
  ["lancamentos", "baixa", '"kits para influenciadores"'],
  ["lancamentos", "baixa", '"campanha com influenciadores" "{ano}"'],
];

/**
 * Seção 10, frentes A-D do pedido "compradores recorrentes" (01/01/2027): a própria empresa relatando,
 * em primeira pessoa, uma compra/distribuição JÁ FEITA — evidência de comportamento de compra, nunca
 * demanda aberta agora. Todos com "site:linkedin.com/posts" (mesmo padrão da descoberta LinkedIn já
 * existente) porque é lá que esse tipo de relato em primeira pessoa aparece; "baixa" prioridade porque
 * ainda não tem histórico de desempenho comercial comprovado nesta biblioteca.
 */
const RECURRING: [string, string][] = [
  // A. onboarding
  ["recorrente_onboarding", 'site:linkedin.com/posts "nossos kits de boas-vindas"'],
  ["recorrente_onboarding", 'site:linkedin.com/posts "entregamos kits de boas-vindas"'],
  ["recorrente_onboarding", 'site:linkedin.com/posts "kit de integração" "novos colaboradores"'],
  ["recorrente_onboarding", 'site:linkedin.com/posts "preparando kits de boas-vindas"'],
  ["recorrente_onboarding", 'site:linkedin.com/posts "personalizamos nossos kits" "colaboradores"'],
  // B. brindes para eventos
  ["recorrente_brindes_evento", 'site:linkedin.com/posts "distribuímos brindes" "{ano}"'],
  ["recorrente_brindes_evento", 'site:linkedin.com/posts "brindes em nosso estande"'],
  ["recorrente_brindes_evento", 'site:linkedin.com/posts "kits para os participantes" "{ano}"'],
  ["recorrente_brindes_evento", 'site:linkedin.com/posts "entrega de brindes no evento"'],
  // C. presentes corporativos
  ["recorrente_presentes", 'site:linkedin.com/posts "presenteamos nossos colaboradores"'],
  ["recorrente_presentes", 'site:linkedin.com/posts "presenteamos nossos clientes"'],
  ["recorrente_presentes", 'site:linkedin.com/posts "kits de final de ano" "colaboradores"'],
  ["recorrente_presentes", 'site:linkedin.com/posts "presentes de reconhecimento" "equipe"'],
  // D. press kits / influenciadores
  ["recorrente_press_kit", 'site:linkedin.com/posts "enviamos press kits"'],
  ["recorrente_press_kit", 'site:linkedin.com/posts "kits personalizados para lançamento"'],
  ["recorrente_press_kit", 'site:linkedin.com/posts "ação de lançamento da marca" "kits"'],
];

export const LIBRARY: LibraryTerm[] = [
  ...EXPLICIT.map(([category, template], i): LibraryTerm => ({ id: `explicit:${category}:${i}`, front: "explicit", category, priority: "alta", template })),
  ...SIGNAL.map(([category, priority, template], i): LibraryTerm => ({ id: `signal:${category}:${i}`, front: "signal", category, priority, template })),
  ...RECURRING.map(([category, template], i): LibraryTerm => ({ id: `recurring:${category}:${i}`, front: "recurring", category, priority: "baixa", template })),
];

const RANK: Record<Priority, number> = { alta: 0, media: 1, baixa: 2 };
const byPriority = (a: LibraryTerm, b: LibraryTerm) => RANK[a.priority] - RANK[b.priority];

/** Desempenho histórico de um termo (de term-performance.ts), só o que pickTerms precisa. */
/**
 * score é o composto comercial de term-performance.ts (leads A, demanda explícita, contato útil,
 * diversidade, custo por qualificado, feedback, orçamento/venda, penalizado por falso-positivo e
 * duplicidade) — opcional só para não quebrar quem ainda monta o literal com queries/yield direto
 * (ex. testes antigos); quando ausente, o ranking usa yield como antes.
 */
export type TermScore = { queries: number; yield: number; score?: number };
const rankOf = (s: TermScore) => s.score ?? s.yield;
/** Fração do orçamento reservada a termos nunca pesquisados (pedido do dono, 03/01/2027): nunca concentrar tudo nos mesmos termos. */
const EXPLORE_RATIO = 0.3;
/** 2+ consultas sem nenhum resultado comercial (score/yield zero): candidato a reduzir frequência (aprendizado contínuo). */
const isUnproductive = (t: LibraryTerm, performance: Map<string, TermScore>) => {
  const s = performance.get(t.id);
  return Boolean(s && s.queries >= 2 && rankOf(s) === 0);
};
const byYieldThenPriority = (performance: Map<string, TermScore>) => (a: LibraryTerm, b: LibraryTerm) =>
  (rankOf(performance.get(b.id)!) - rankOf(performance.get(a.id)!)) || byPriority(a, b);

/** Ordena pelo rendimento real, reservando parte do orçamento para termos sem histórico (exploração) e deixando os improdutivos por último. */
function rankByPerformance(available: LibraryTerm[], performance: Map<string, TermScore>, budget: number): LibraryTerm[] {
  const unseen = available.filter((t) => !performance.has(t.id)).sort(byPriority);
  const seen = available.filter((t) => performance.has(t.id));
  const unproductive = seen.filter((t) => isUnproductive(t, performance)).sort(byPriority);
  const productive = seen.filter((t) => !isUnproductive(t, performance)).sort(byYieldThenPriority(performance));
  const exploreSlots = Math.min(unseen.length, Math.ceil(budget * EXPLORE_RATIO));
  const explore = unseen.slice(0, exploreSlots);
  return [...explore, ...productive, ...unseen.slice(exploreSlots), ...unproductive];
}

export function pickTerms(opts: { front?: Front | "all"; budget: number; exclude?: Set<string>; performance?: Map<string, TermScore> }): LibraryTerm[] {
  const exclude = opts.exclude ?? new Set<string>();
  const available = LIBRARY.filter((t) => !exclude.has(t.id) && (opts.front === "all" || !opts.front || t.front === opts.front));
  if (opts.performance) return rankByPerformance(available, opts.performance, opts.budget).slice(0, opts.budget);
  if (opts.front !== "all" && opts.front) return [...available].sort(byPriority).slice(0, opts.budget);

  // front "all": intercala as três frentes, cada uma já ordenada por prioridade.
  const explicit = available.filter((t) => t.front === "explicit").sort(byPriority);
  const signal = available.filter((t) => t.front === "signal").sort(byPriority);
  const recurring = available.filter((t) => t.front === "recurring").sort(byPriority);
  const out: LibraryTerm[] = [];
  for (let i = 0; out.length < opts.budget && (i < explicit.length || i < signal.length || i < recurring.length); i++) {
    if (i < explicit.length) out.push(explicit[i]);
    if (out.length < opts.budget && i < signal.length) out.push(signal[i]);
    if (out.length < opts.budget && i < recurring.length) out.push(recurring[i]);
  }
  return out.slice(0, opts.budget);
}
