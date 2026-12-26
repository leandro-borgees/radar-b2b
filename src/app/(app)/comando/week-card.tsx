import { Card, Empty, Table } from "@/components/ui";
import { brl, date } from "@/lib/format";
import type { WeekPlan } from "@/modules/agents/plan";

const QUOTA_MODE: Record<string, string> = { off: "desligado", manual: "envio manual", auto: "envio automático" };

export function WeekCard({ week }: { week: WeekPlan | null }) {
  if (!week) return <Card title="Semana"><Empty>Gere o plano do dia para montar a semana.</Empty></Card>;
  const { objectives: o, capacity: c, quotas: q, budget: b } = week;
  return (
    <Card title={`Semana de ${date(week.from)} a ${date(week.to)}`}>
      <div className="space-y-1 text-sm">
        <p><span className="font-medium">Objetivos: </span>{o.goals || "não informados em Configurar o Radar"}</p>
        <p><span className="font-medium">Público: </span>{[...o.segments, ...o.regions].join(", ") || "segmentos e regiões não informados"}</p>
        <p><span className="font-medium">Capacidade: </span>{c.perWeek} contatos na semana ({c.perDay} por dia, {c.workDays} dia(s) úteis).
          {" "}Na fila: {c.overdueFollowups} retorno(s) atrasado(s), {c.openTasks} tarefa(s) vencida(s), {c.classA} oportunidade(s) classe A, {c.drafts} rascunho(s).</p>
        <p><span className="font-medium">Cotas: </span>e-mail {QUOTA_MODE[q.emailMode] ?? q.emailMode}{q.emailPerDay !== null && `, até ${q.emailPerDay} por dia`};
          WhatsApp {q.whatsappPerDay !== null ? `até ${q.whatsappPerDay} por dia` : "no limite padrão"}.</p>
        <p><span className="font-medium">Mídia no mês: </span>{b.spentCents === null ? "gasto não informado" : brl(b.spentCents)} de {b.limitCents ? brl(b.limitCents) : "verba não informada"}.</p>
      </div>
      <h3 className="mb-1 mt-3 text-sm font-medium">Estratégia por canal</h3>
      {!week.channels.length ? <p className="text-sm">Ainda não há lead, contato ou gasto registrado por canal.</p> : (
        <Table head={["Canal", "Leads (90 dias)", "Vendas", "Contatos (30 dias)", "Respostas", "Gasto no mês", "Próximo passo"]}>
          {week.channels.map((r) => (
            <tr key={r.channel}>
              <td>{r.label}</td><td>{r.leads}</td><td>{r.won}</td><td>{r.contacts}</td><td>{r.replies}</td>
              <td>{r.spentCents === null ? "—" : brl(r.spentCents)}</td><td>{r.action}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
