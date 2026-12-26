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

/** Segunda a domingo da semana que contém `day`. */
export function weekOf(day: string) {
  const at = Date.parse(`${day}T00:00:00Z`);
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const from = at - ((new Date(at).getUTCDay() + 6) % 7) * 86_400_000;
  return { from: iso(from), to: iso(from + 6 * 86_400_000) };
}

export const CHANNEL_LABEL: Record<string, string> = {
  google_search: "Pesquisa Google", instagram: "Instagram", email: "E-mail", whatsapp: "WhatsApp", call: "Ligação",
  linkedin: "LinkedIn", visit: "Visita", site: "Site", other: "Outro", unknown: "Origem não informada",
};

export type ChannelFacts = {
  channel: string; leads: number; won: number;
  /** Gasto de mídia real no mês; null = nenhum registrado. */
  spentCents: number | null;
  contacts: number; replies: number;
};
export type ChannelLine = ChannelFacts & { label: string; action: string };

/** Uma linha por canal com dado registrado. Sem amostra mínima não há taxa nem comparação. */
export function channelStrategy(rows: ChannelFacts[], o: { minSample: number; emailMode: string }): ChannelLine[] {
  return [...rows].sort((a, b) => b.won - a.won || b.leads - a.leads || b.contacts - a.contacts).map((r) => {
    let action: string;
    if (r.channel === "unknown") action = "Registrar a origem dos próximos leads para poder comparar canais.";
    else if (r.spentCents && !r.leads) action = "Há gasto sem lead atribuído: conferir campanha e rastreio antes de ampliar.";
    else if (r.channel === "email" && o.emailMode === "off") action = "Envio de e-mail desligado: as abordagens dependem de contato manual.";
    else if (r.leads >= o.minSample) action = `${r.won} de ${r.leads} leads viraram venda: comparar com os demais canais antes de mudar o esforço.`;
    else if (r.leads) action = `Amostra insuficiente (${r.leads} lead(s), mínimo ${o.minSample}): manter e medir.`;
    else action = r.replies ? `Responder e registrar o resultado das ${r.replies} resposta(s).` : "Sem lead atribuído no período: medir antes de concluir.";
    return { ...r, label: CHANNEL_LABEL[r.channel] ?? r.channel, action };
  });
}

export type WeekPlan = {
  from: string; to: string;
  objectives: { goals: string | null; segments: string[]; regions: string[] };
  capacity: { perDay: number; workDays: number; perWeek: number; overdueFollowups: number; openTasks: number; classA: number; drafts: number };
  quotas: { emailPerDay: number | null; emailMode: string; whatsappPerDay: number | null };
  budget: Budget;
  channels: ChannelLine[];
};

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
