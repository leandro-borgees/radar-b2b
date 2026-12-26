import { Card, Table } from "@/components/ui";
import { MIN_SAMPLE } from "@/modules/learning/stats";
import { PERFORMANCE_DAYS, type Performance } from "@/modules/quality/performance";

type Row = Performance["skills"][number] & { calls?: number };

export function PerformanceCard({ data }: { data: Performance }) {
  const section = (title: string, rows: Row[], head: string) => !rows.length
    ? <p className="text-sm text-stone-600">{title}: nenhuma execução registrada no período.</p>
    : (
      <Table head={[title, "Execuções", "Falhas", head, "Custo de IA (US$)", "Tempo mediano"]} label={title}>
        {rows.map((r) => (
          <tr key={r.key}>
            <td>{r.label}</td><td>{r.runs}</td><td>{r.errors}</td>
            <td>{r.blocked} de {r.calls ?? r.runs}
              {r.blockRate === null ? " (amostra insuficiente)" : ` (${(r.blockRate * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%)`}</td>
            <td>{r.costMicros === null ? "não medido" : (r.costMicros / 1e6).toFixed(4)}{r.unpriced > 0 && `; ${r.unpriced} sem preço`}</td>
            <td>{r.medianSeconds === null ? "não medido" : `${Math.round(r.medianSeconds)} s (n=${r.timed})`}</td>
          </tr>
        ))}
      </Table>
    );
  return (
    <Card title={`Por agente e por Skill (últimos ${PERFORMANCE_DAYS} dias)`}>
      <div className="space-y-4">
        {section("Agente", data.agents, "Ferramentas recusadas pela política")}
        {section("Skill", data.skills, "Recusadas pelo contrato")}
      </div>
      <p className="mt-2 text-xs text-stone-600">
        Taxa só a partir de {MIN_SAMPLE}. O fiscal não registra o que aprova, por isso os achados abaixo não têm taxa.
        Skill usada no atendimento, sem tarefa própria, não tem custo nem tempo medidos.
      </p>
    </Card>
  );
}
