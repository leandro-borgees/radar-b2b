/** Prioridade explicável: soma de fatores com motivo. Não há probabilidade nem margem calculada aqui. */
import type { Item } from "@/modules/crm/queue";

export type Reason = { factor: string; points: number; reason: string };
export type Candidate = {
  key: string; title: string; href: string; opportunityId: string | null; agentTaskId: string | null;
  reasons: Reason[]; nextAction: string; dependency: string | null;
};

const DAY = 86_400_000;
const brl = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Oportunidade da central comercial. Sem motivo para hoje, devolve null. */
export function scoreOpportunity(item: Item, valueCents: number, now: Date): Candidate | null {
  const o = item.opp!;
  const reasons: Reason[] = [];
  const add = (factor: string, points: number, reason: string) => reasons.push({ factor, points, reason });
  let nextAction = o.next_action?.trim() || "";
  if (item.sections.includes("inbound")) {
    add("urgência", 60, "Procurou a empresa e ainda não teve resposta");
    if (item.sla?.state === "overdue") add("urgência", 20, "Prazo da primeira resposta vencido");
    nextAction ||= "Responder o contato";
  }
  const due = [o.next_action_at, o.taskDueAt].filter((d): d is string => !!d).map((d) => Date.parse(d));
  const overdue = due.length ? Math.floor((now.getTime() - Math.min(...due)) / DAY) : -1;
  if (overdue >= 0) add("urgência", 20 + Math.min(15, overdue), `Retorno atrasado há ${overdue} dia(s)`);
  if (item.alerts.includes("prazo")) add("prazo", 20, "Entrega desejada dentro do prazo mínimo de produção");
  if (valueCents > 0) add("impacto", 10 + Math.min(20, Math.floor(valueCents / 100_000)), `Proposta em aberto de ${brl(valueCents)}`);
  if (!reasons.length) return null;
  if (o.score_class === "A" || o.score_class === "B") add("evidência", o.score_class === "A" ? 10 : 5, `Classe ${o.score_class} pelas regras de pontuação`);
  if (o.manual_priority) add("prioridade manual", 15, "Marcada como prioridade pela equipe");
  return {
    key: `opp:${o.id}`, title: item.title, href: `/funil/${o.id}`, opportunityId: o.id, agentTaskId: null, reasons,
    nextAction: nextAction || (valueCents > 0 ? "Cobrar retorno da proposta" : "Definir a próxima ação"),
    dependency: item.alerts.includes("bloqueada") ? "Há um bloqueio registrado na oportunidade: resolver antes" : null,
  };
}

export const total = (c: { reasons: Reason[] }) => c.reasons.reduce((t, r) => t + r.points, 0);
