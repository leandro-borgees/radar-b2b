/** Inventário inicial: processos já existentes no Radar descritos para delegação. Entram desligados. */
import type { ProcessSpec, Step } from "./contract";

const step = (key: string, title: string, type: Step["type"], action = "", dependsOn: string[] = [], extra: Partial<Step> = {}): Step =>
  ({ key, title, type, action, dependsOn, input: {}, optional: false, ...extra });
const agent = (key: string, title: string, action: string, dependsOn: string[] = [], extra: Partial<Step> = {}) =>
  step(key, title, "agent", action, dependsOn, extra);
const human = (key: string, title: string, dependsOn: string[] = [], deadlineHours?: number) =>
  step(key, title, "human", "", dependsOn, { deadlineHours });
const approve = (key: string, title: string, dependsOn: string[]) => step(key, title, "approval", "", dependsOn, { deadlineHours: 24 });

type Item = { slug: string; spec: ProcessSpec };
function item(slug: string, name: string, objective: string, steps: Step[], o: Partial<ProcessSpec> & { commitment?: boolean } = {}): Item {
  const { commitment = false, ...over } = o;
  return { slug, spec: {
    name, objective, owner: "Proprietário", frequency: "Sob demanda", volume: "", inputs: "", outputs: "", sla: "", cost: "",
    rules: "Nada é enviado, publicado ou gasto por este processo sem as permissões já exigidas.", dependencies: "", handoff: "",
    doneWhen: "Todas as etapas concluídas.", kpi: "", risk: "low", autonomy: "suggest", trigger: { type: "manual" }, maxOpenRuns: 1,
    delegation: { recurring: true, documented: true, computer: true, detectable: true, commitment },
    steps, ...over,
  } };
}

/** Agenda no horário de São Paulo. Tudo entra desligado: a hora pode ser mudada antes de ligar. */
const daily = (time: string): ProcessSpec["trigger"] => ({ type: "schedule", every: "daily", time });
const monday = (time: string): ProcessSpec["trigger"] => ({ type: "schedule", every: "weekly", weekday: 1, time });

export const PROCESS_CATALOG: Item[] = [
  item("ciclo-radar", "Ciclo diário de radar", "Varrer fontes, conferir aderência e integridade todos os dias.", [
    agent("mercado", "Varrer fontes e prazos", "market:market.sweep"),
    agent("perfil", "Conferir aderência ao perfil", "research:research.icp", ["mercado"]),
    agent("qualidade", "Conferir integridade", "quality:quality.check", ["mercado"]),
    agent("plano", "Atualizar o plano do dia", "director:director.plan", ["perfil", "qualidade"]),
  ], { frequency: "Diária", kpi: "Sinais aptos por dia", trigger: daily("07:00") }),
  item("qualificacao", "Qualificação de oportunidades", "Repriorizar e preparar abordagens.", [
    agent("mercado", "Conferir aderência ao perfil", "research:research.icp"),
    agent("rascunho", "Preparar abordagens", "prospecting:prospecting.draft", ["mercado"]),
    human("revisar", "Revisar as abordagens preparadas", ["rascunho"], 24),
  ]),
  item("lead-recebido", "Lead recebido", "Responder rapidamente quem procurou.", [
    human("qualificar", "Ler o pedido e qualificar", [], 2),
    human("responder", "Responder o lead", ["qualificar"], 4),
  ], { trigger: { type: "event", event: "lead.novo" }, maxOpenRuns: 5, sla: "Responder em até 4 horas", kpi: "Tempo até a primeira resposta" }),
  item("cotacao-proposta", "Cotação e proposta", "Montar, conferir e enviar a proposta.", [
    human("montar", "Montar a cotação com preço e margem do sistema", [], 24),
    approve("aprovar", "Aprovar a proposta", ["montar"]),
    human("enviar", "Enviar a proposta ao cliente", ["aprovar"], 24),
  ], { commitment: true, risk: "high", autonomy: "approval" }),
  item("follow-up", "Follow-up comercial", "Não deixar próxima ação vencer.", [
    agent("plano", "Levantar o que venceu", "director:director.plan"),
    human("tratar", "Fazer os retornos vencidos", ["plano"], 24),
  ], { frequency: "Diária", trigger: daily("08:30") }),
  item("reativacao", "Reativação e recompra", "Sugerir pós-venda, recompra e recuperação.", [
    agent("varrer", "Sugerir ações de retenção", "retention:retention.scan"),
    human("escolher", "Escolher quais abordar", ["varrer"], 48),
  ], { frequency: "Semanal", risk: "medium", trigger: monday("09:30") }),
  item("campanha", "Campanha de mídia", "Analisar e decidir ajustes de campanha.", [
    agent("analisar", "Analisar mídia", "traffic:analyze"),
    approve("aprovar", "Aprovar o ajuste", ["analisar"]),
    human("aplicar", "Aplicar o ajuste em Anúncios", ["aprovar"], 48),
  ], { commitment: true, risk: "high", autonomy: "approval" }),
  item("marketing", "Material de marketing", "Rascunhar e revisar peças.", [
    agent("rascunhar", "Rascunhar material", "creative:creative.draft"),
    approve("aprovar", "Aprovar o material", ["rascunhar"]),
  ], { commitment: true, risk: "medium", autonomy: "approval" }),
  item("reuniao", "Reunião comercial", "Preparar, registrar e cumprir o combinado.", [
    human("preparar", "Preparar a reunião"),
    human("registrar", "Registrar o combinado e o próximo passo", ["preparar"]),
  ], { delegation: { recurring: true, documented: true, computer: false, detectable: true, commitment: true }, autonomy: "off" }),
  item("margem", "Exceção de margem", "Decidir exceções abaixo do piso.", [
    human("justificar", "Registrar o motivo e a margem calculada"),
    approve("decidir", "Decidir a exceção", ["justificar"]),
  ], { commitment: true, risk: "high", autonomy: "approval" }),
  item("qualidade", "Qualidade dos registros", "Achar registros incompletos antes do cliente.", [
    agent("conferir", "Conferir integridade", "quality:quality.check"),
  ], { frequency: "Diária", autonomy: "auto_limited", trigger: daily("07:30") }),
  item("relatorio-diario", "Relatório diário", "Entregar o plano do dia.", [
    agent("plano", "Plano do dia", "director:director.plan"),
  ], { frequency: "Diária", autonomy: "auto_limited", trigger: daily("08:00") }),
  item("leitura-diaria", "Leitura diária dos indicadores", "Resumir os números do dia e propor prioridades.", [
    step("resumir", "Resumir os indicadores", "skill", "briefing-diretor", [], { input: { indicadores: "{{indicadores}}" } }),
    human("ler", "Ler e decidir a prioridade", ["resumir"], 8),
  ], { frequency: "Diária", trigger: daily("08:15"), dependencies: "Skill “Briefing do diretor comercial” publicada." }),
  item("leitura-funil", "Leitura semanal do funil", "Apontar onde o funil trava, com o tamanho da amostra.", [
    step("analisar", "Analisar o funil", "skill", "analise-funil", [], { input: { etapas: "{{funil}}", periodo: "{{periodo}}" } }),
    human("decidir", "Decidir o ajuste", ["analisar"], 72),
  ], { frequency: "Semanal", trigger: monday("09:15"), dependencies: "Skill “Análise de funil” publicada." }),
  item("relatorio-semanal", "Relatório semanal", "Medir resultados e sugerir ajustes.", [
    agent("analise", "Relatório e sugestões", "analyst:analyst.report"),
    human("decidir", "Decidir os ajustes sugeridos", ["analise"], 72),
  ], { frequency: "Semanal", trigger: monday("09:00") }),
  item("campanha-sazonal", "Campanha sazonal", "Planejar uma data do calendário com antecedência.", [
    human("demanda", "Identificar a demanda e quem pode comprar"),
    human("ofertas", "Selecionar ofertas viáveis no prazo", ["demanda"]),
    human("margem", "Revisar preço e margem das ofertas", ["ofertas"]),
    human("materiais", "Gerar material e página em rascunho", ["margem"]),
    human("aprovar", "Aprovar a campanha no calendário", ["materiais"]),
    human("campanha", "Acionar os canais elegíveis", ["aprovar"]),
    human("medir", "Medir o resultado", ["campanha"]),
    human("encerrar", "Encerrar e registrar o aprendizado", ["medir"]),
  ], { trigger: { type: "manual" }, maxOpenRuns: 5, frequency: "Por data do calendário" }),
  item("alertas", "Alertas operacionais", "Conferir o que precisa de atenção.", [
    agent("plano", "Levantar riscos e pendências", "director:director.plan"),
    human("tratar", "Tratar os alertas", ["plano"], 8),
  ]),
];
