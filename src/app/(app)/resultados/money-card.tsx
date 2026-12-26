import { Card } from "@/components/ui";
import { brl, date } from "@/lib/format";
import type { Money } from "@/modules/reports/money";

export function MoneyCard({ money: m, timezone }: { money: Money; timezone: string }) {
  const month = m.month.split("-").reverse().join("/");
  return (
    <Card title={`Faturado, recebido e gasto de IA em ${month}`}>
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-stone-600">Faturado</dt><dd className="font-medium">{m.finance ? brl(m.finance.invoicedCents) : "sem acesso ao financeiro"}</dd></div>
        <div><dt className="text-stone-600">Recebido</dt><dd className="font-medium">{m.finance ? brl(m.finance.receivedCents) : "sem acesso ao financeiro"}</dd></div>
        <div><dt className="text-stone-600">Gasto de IA (estimado)</dt><dd className="font-medium">
          {!m.ai ? "visível só ao proprietário" : !m.ai.calls && !m.ai.videoMicros ? "nenhuma chamada registrada"
            : `US$ ${(m.ai.costMicros / 1e6).toFixed(4)} em ${m.ai.calls} chamada(s), ${m.ai.tokens.toLocaleString("pt-BR")} tokens`
              + (m.ai.unpriced ? `; ${m.ai.unpriced} sem preço conhecido` : "")
              + (m.ai.videoMicros ? `; vídeo do estúdio: US$ ${(m.ai.videoMicros / 1e6).toFixed(4)} à parte` : "")}
        </dd></div>
      </dl>
      <p className="mt-2 text-xs text-stone-600">Valores brutos lançados (sem abater cancelamento e desconto), pela data do lançamento, sem pedidos marcados como teste, simulação ou duplicata.</p>
      <p className="mt-2 text-xs text-stone-600">
        Dados mais recentes: {m.freshness.map((f) => `${f.label}: ${f.asOf ? date(f.asOf, timezone) : f.status}`).join("; ")}.
        Calculado em {date(m.computedAt, timezone)}.
      </p>
    </Card>
  );
}
