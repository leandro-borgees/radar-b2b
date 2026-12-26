/** Os 13 agentes operacionais: objetivo, ferramentas permitidas e nível de modelo padrão. Sem banco. */
import type { Tier } from "@/modules/ai/provider";
import type { ToolDef } from "./types";

export type AgentDef = { key: string; label: string; objective: string; tier: Tier; tools: ToolDef[] };

const read = (name: string, label: string): ToolDef => ({ name, label, effect: "read" });
const draft = (name: string, label: string): ToolDef => ({ name, label, effect: "draft" });
const write = (name: string, label: string): ToolDef => ({ name, label, effect: "write" });
const external = (name: string, label: string): ToolDef => ({ name, label, effect: "external" });

export const AGENTS: AgentDef[] = [
  { key: "director", label: "Diretor estratégico", tier: "advanced",
    objective: "Agendar objetivos, distribuir tarefas, priorizar e consolidar o relatório diário.",
    tools: [read("metrics.read", "Ler indicadores"), read("tasks.read", "Ler fila de agentes"), draft("plan.save", "Salvar plano e relatório"), write("tasks.create", "Criar tarefas para agentes")] },
  { key: "market", label: "Inteligência de mercado", tier: "standard",
    objective: "Detectar sinais, feiras, notícias e concorrentes em fontes autorizadas.",
    tools: [read("sources.fetch", "Ler fontes permitidas"), read("calendar.read", "Ler calendário"), draft("signals.save", "Registrar sinais"), draft("competitors.save", "Registrar observações")] },
  { key: "research", label: "Pesquisa empresarial", tier: "standard",
    objective: "Identificar empresas dentro do perfil ideal e do contexto.",
    tools: [read("companies.read", "Ler empresas"), read("web.search", "Pesquisar na web"), draft("signals.save", "Registrar sinais"), write("companies.write", "Cadastrar empresas")] },
  { key: "enrichment", label: "Enriquecimento", tier: "economy",
    objective: "Validar empresa, fonte e contatos profissionais.",
    tools: [read("companies.read", "Ler empresas"), read("site.fetch", "Ler site da empresa"), draft("evidence.save", "Registrar evidências"), write("contacts.write", "Gravar contatos"), write("companies.write", "Atualizar empresa")] },
  { key: "prospecting", label: "Prospecção", tier: "standard",
    objective: "Criar argumentos, sugerir canal e agendar próximos passos.",
    tools: [read("crm.read", "Ler oportunidades"), draft("outreach.draft", "Preparar mensagens"), draft("score.save", "Recalcular a pontuação"), write("cadence.write", "Inscrever em cadência"), write("tasks.write", "Criar tarefas")] },
  { key: "attendance", label: "Atendimento comercial", tier: "standard",
    objective: "Receber, qualificar, recomendar produtos e passar para o operador.",
    tools: [read("crm.read", "Ler oportunidades"), read("catalog.read", "Ler catálogo"), read("knowledge.read", "Ler base de conhecimento"), draft("qualification.save", "Salvar qualificação e resposta sugerida"), write("quotes.draft", "Criar rascunho de cotação"), external("whatsapp.reply", "Responder o cliente no WhatsApp (resposta automática)")] },
  { key: "traffic", label: "Gestor de tráfego", tier: "standard",
    objective: "Analisar mídia, recomendar e executar apenas mudanças autorizadas.",
    tools: [read("ads.read", "Ler campanhas e métricas"), draft("recommendations.save", "Registrar recomendações"), external("ads.change", "Alterar campanha autorizada")] },
  { key: "creative", label: "Estúdio criativo", tier: "standard",
    objective: "Gerar textos, imagens, vídeos e materiais comerciais originais.",
    tools: [read("catalog.read", "Ler catálogo"), draft("assets.save", "Salvar rascunhos de material"), external("media.generate", "Gerar mídia em provedor pago")] },
  { key: "partners", label: "Parcerias", tier: "economy",
    objective: "Localizar potenciais parceiros e acompanhar o relacionamento.",
    tools: [read("companies.read", "Ler empresas"), read("web.search", "Pesquisar na web"), draft("partnerships.save", "Registrar parceiros"), write("tasks.write", "Criar tarefas")] },
  { key: "retention", label: "Retenção", tier: "economy",
    objective: "Identificar recompra, recuperação e indicações.",
    tools: [read("orders.read", "Ler pedidos"), draft("retention.save", "Sugerir ações"), write("tasks.write", "Criar tarefas"), external("cadence.enroll", "Inscrever na reativação autorizada")] },
  { key: "tenders", label: "Compras públicas", tier: "standard",
    objective: "Pesquisar e resumir editais, requisitos e viabilidade.",
    tools: [read("pncp.read", "Consultar o PNCP"), draft("tenders.save", "Registrar editais"), write("tasks.write", "Criar tarefas")] },
  { key: "analyst", label: "Analista de resultados", tier: "advanced",
    objective: "Medir desempenho e recomendar ajustes com tamanho de amostra explícito.",
    tools: [read("metrics.read", "Ler indicadores"), draft("insights.save", "Registrar recomendações")] },
  { key: "quality", label: "Qualidade", tier: "economy",
    objective: "Verificar evidências, integridade, riscos e saídas dos outros agentes.",
    tools: [read("records.read", "Ler registros"), draft("findings.save", "Registrar achados")] },
];

export const agentDef = (key: string) => AGENTS.find((a) => a.key === key) ?? null;

export type Autonomy = "suggest" | "draft" | "execute";
/** Decide se o agente pode usar a ferramenta. Devolve o motivo da recusa ou null. */
export function denial(agent: string, tool: string, cfg: { autonomy: Autonomy; disabled_tools: string[]; manual: boolean }) {
  const def = agentDef(agent)?.tools.find((t) => t.name === tool);
  if (!def) return "Ferramenta não permitida para este agente";
  if (cfg.disabled_tools.includes(tool)) return "Ferramenta desativada pelo operador";
  if (def.effect === "write" && cfg.autonomy !== "execute" && !cfg.manual) return "Autonomia atual não permite alterar registros";
  if (def.effect === "external" && cfg.autonomy !== "execute") return "Ação externa exige autonomia de execução";
  return null;
}
