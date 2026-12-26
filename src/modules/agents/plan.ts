/** Regras puras do diretor e da qualidade. */
export type PlanFacts = {
  day: string; newSignals: number; overdueFollowups: number; openTasksDue: number; classA: number;
  unanswered: number; pendingApprovals: number; failedTasks: number; waitingHuman: number; failedSources: number;
  slaOverdue?: number; adRecommendations?: number; connectionErrors?: number; expiringAuthorizations?: number;
};

/** Zero em `limitCents` = verba não informada; `spentCents` nulo = nenhum gasto registrado no mês. */
export type Budget = { limitCents: number; spentCents: number | null };

const brl = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function buildRisks(f: PlanFacts, b: Budget): string[] {
  const risks: string[] = [];
  if (f.slaOverdue) risks.push(`${f.slaOverdue} lead(s) fora do prazo de atendimento.`);
  const spent = b.spentCents;
  if (spent !== null && spent > 0) {
    if (!b.limitCents) risks.push(`Há gasto de mídia no mês (${brl(spent)}) sem verba mensal informada.`);
    else if (spent > b.limitCents) risks.push(`Verba do mês estourada: ${brl(spent)} de ${brl(b.limitCents)}.`);
    else {
      const [year, month, day] = f.day.split("-").map(Number);
      const projected = Math.round((spent / day) * new Date(Date.UTC(year, month, 0)).getUTCDate());
      if (projected > b.limitCents) risks.push(`No ritmo atual o mês fecha em cerca de ${brl(projected)}, acima da verba de ${brl(b.limitCents)}.`);
    }
  }
  if (f.expiringAuthorizations) risks.push(`${f.expiringAuthorizations} autorização(ões) de anúncio vencem em até 3 dias.`);
  return risks;
}
export type Priority = { text: string; href: string; you: boolean };

/** Ordem por impacto comercial: quem já procurou, depois compromissos, depois oportunidades e manutenção. */
export function buildPlan(f: PlanFacts): Priority[] {
  const items: [number, string, string, boolean][] = [
    [f.slaOverdue ?? 0, "lead(s) fora do prazo de atendimento", "/atendimento", true],
    [f.unanswered, "contato(s) recebido(s) sem resposta", "/hoje", true],
    [f.overdueFollowups, "retorno(s) atrasado(s)", "/hoje", true],
    [f.openTasksDue, "tarefa(s) vencida(s)", "/comando#tarefas", true],
    [f.pendingApprovals, "aprovação(ões) aguardando decisão", "/comando", true],
    [f.classA, "oportunidade(s) classe A em aberto", "/hoje?classe=A", true],
    [f.newSignals, "sinal(is) novo(s) para triar", "/sinais", true],
    [f.connectionErrors ?? 0, "conta(s) de anúncio ou canal com erro", "/anuncios/conexoes", true],
    [f.adRecommendations ?? 0, "recomendação(ões) de anúncio para decidir", "/anuncios/recomendacoes", true],
    [f.waitingHuman, "tarefa(s) de agente pedindo sua revisão", "/agentes?status=waiting_human", true],
    [f.failedTasks, "tarefa(s) de agente com falha", "/agentes?status=failed", false],
    [f.failedSources, "fonte(s) com falha de coleta", "/sinais/fontes", false],
  ];
  return items.filter(([n]) => n > 0).map(([n, text, href, you]) => ({ text: `${n} ${text}`, href, you }));
}

export type Issue = { type: string; id: string; label: string; problem: string };
export function findIssues(
  signals: { id: string; company_name: string; source_url: string | null; evidence: string | null; fact_level: string; occurs_on: string | null }[],
  opportunities: { id: string; title: string; next_action: string | null; score: number | null }[],
  day: string,
): Issue[] {
  const issues: Issue[] = [];
  for (const s of signals) {
    const add = (problem: string) => issues.push({ type: "signal", id: s.id, label: s.company_name, problem });
    if (s.fact_level === "confirmed" && !s.source_url && !s.evidence) add("marcado como fato sem evidência");
    if (s.occurs_on && s.occurs_on < day) add("data já passou");
  }
  for (const o of opportunities) {
    const add = (problem: string) => issues.push({ type: "opportunity", id: o.id, label: o.title, problem });
    if (!o.next_action?.trim()) add("sem próxima ação");
    if (o.score === null) add("sem pontuação");
  }
  return issues;
}
