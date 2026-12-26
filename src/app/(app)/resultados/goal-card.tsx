import Link from "next/link";
import { Badge, buttonCls, Card, Field, ghostCls, inputCls, Table } from "@/components/ui";
import { brl, date } from "@/lib/format";
import { MIN_SAMPLE } from "@/modules/learning/stats";
import type { Area } from "@/modules/reports/bottlenecks";
import type { Assumption, GoalStatus } from "@/modules/reports/goal";
import { EXCLUSION_REASON } from "@/modules/reports/sales";
import { excludeOrder, includeOrder, saveGoal } from "./goal-actions";

const SOURCE = { history: "histórico", hypothesis: "hipótese", missing: "sem amostra" } as const;
const TARGET = { configured: "definida para o mês", inherited: "herdada do mês anterior configurado", default: "padrão" } as const;
const reais = (cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2).replace(".", ","));
const percent = (bps: number) => `${(bps / 100).toLocaleString("pt-BR")}%`;

const STATE = { bottleneck: "hipótese de gargalo", no_signal: "sem sinal", small_sample: "amostra insuficiente", not_informed: "não informado" } as const;

export function GoalCard({ goal: g, areas }: { goal: GoalStatus; areas: Area[] }) {
  const editable = g.exclusionsAvailable;
  const typed = (a: Assumption, f: (v: number) => string) => (a.source === "hypothesis" ? f(a.value!) : "");
  const described = (a: Assumption, f: (v: number) => string) =>
    a.value === null ? `sem amostra (n=${a.n}); digite uma hipótese` : `${f(a.value)} (${SOURCE[a.source]}, n=${a.n})`;
  return (
    <Card title={`Meta de ${g.month.split("-").reverse().join("/")}`}>
      <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Meta em pedidos", `${brl(g.targetCents)} (${TARGET[g.targetSource]})`],
          ["Pedidos fechados válidos", `${brl(g.closedCents)} em ${g.orders} pedido(s)`],
          ["Falta", brl(g.gapCents)],
          ["Por dia útil restante", g.requiredPerDayCents === null ? "sem dia útil restante" : brl(g.requiredPerDayCents)],
          ["Esperado até ontem", brl(g.expectedToDateCents)],
          ["Dias úteis", `${g.businessDays.elapsed} encerrados, ${g.businessDays.remaining} restantes (com hoje) de ${g.businessDays.total}`],
          ["Propostas abertas", `${g.openProposals.count} somando ${brl(g.openProposals.cents)}`],
          ["Fora da conta", `${g.cancelledOrders} cancelado(s), ${g.excludedOrders} excluído(s)`],
        ].map(([k, v]) => <div key={k}><dt className="text-stone-600">{k}</dt><dd className="font-medium">{v}</dd></div>)}
      </dl>

      <h3 className="mt-4 text-sm font-medium">Para cobrir o que falta</h3>
      <p className="text-sm">
        {"error" in g.plan ? g.plan.error : `${g.plan.orders} pedidos, ${g.plan.proposals} propostas e ${g.plan.leads} leads`
          + (g.plan.leadsPerDay === null ? "." : `: ${g.plan.leadsPerDay} leads e ${g.plan.proposalsPerDay} propostas por dia útil.`)}
      </p>
      <p className="text-xs text-stone-600">
        Ticket: {described(g.rates.ticket, brl)}. Lead para proposta: {described(g.rates.leadToProposal, percent)}.
        Proposta para pedido: {described(g.rates.proposalToOrder, percent)}. Arredondado para cima em cada etapa.
      </p>

      <h3 className="mt-4 text-sm font-medium">Cenários</h3>
      {g.scenarios.length ? (
        <ul className="text-sm">{g.scenarios.map((s) => <li key={s.key}><strong>{s.label}:</strong> {brl(s.forecastCents)}. <span className="text-stone-600">{s.assumption}</span></li>)}</ul>
      ) : <p className="text-sm text-stone-600">Sem base para cenário: falta amostra de propostas decididas ou uma hipótese.</p>}

      <h3 className="mt-4 text-sm font-medium">Gargalos</h3>
      {g.bottlenecks.length ? <ul className="text-sm">{g.bottlenecks.map((b) => <li key={b.stage}><Badge tone="warn">hipótese</Badge> {b.note}</li>)}</ul>
        : <p className="text-sm text-stone-600">Sem evidência suficiente para apontar gargalo.</p>}
      <p className="text-xs text-stone-600">
        Entradas de 15 a 104 dias atrás contra as anteriores. {g.stageSamples.map((s) =>
          `${s.stage}: ${s.recent[0]}/${s.recent[1]} e ${s.baseline[0]}/${s.baseline[1]}`
          + (s.recent[1] < MIN_SAMPLE || s.baseline[1] < MIN_SAMPLE ? " (amostra insuficiente)" : "")).join("; ")}.
        Contato e resposta só contam quando registrados.
      </p>

      <h3 className="mt-4 text-sm font-medium">Margem, preço, cotação, follow-up, páginas e anúncios</h3>
      <ul className="text-sm">{areas.map((a) => (
        <li key={a.area}><strong>{a.label}:</strong> <Badge tone={a.state === "bottleneck" ? "warn" : "neutral"}>{STATE[a.state]}</Badge> {a.note}</li>
      ))}</ul>
      <p className="text-xs text-stone-600">Últimos 90 dias; preço considera oportunidades dos últimos 12 meses.</p>

      <h3 className="mt-4 text-sm font-medium">Tempo até cada etapa (entradas dos últimos 12 meses)</h3>
      <ul className="text-sm">{g.times.map((t) => (
        <li key={t.label}>{t.label}: {t.medianDays === null ? "sem registro" : `mediana de ${t.medianDays.toLocaleString("pt-BR")} dia(s), n=${t.n}`}
          {t.insufficient && t.medianDays !== null && " (amostra insuficiente)"}
          {t.inconsistent > 0 && `; ${t.inconsistent} com data anterior à entrada, fora da conta`}</li>
      ))}</ul>
      {g.dataQuality.map((t) => <p key={t} className="mt-2 text-sm"><Badge tone="warn">dados</Badge> {t}</p>)}

      {editable && (
        <form action={saveGoal} className="mt-4 flex flex-wrap items-end gap-2">
          <Field label="Meta (R$)"><input name="target" required inputMode="decimal" defaultValue={reais(g.targetCents)} className={inputCls} /></Field>
          <Field label="Ticket (R$, vazio = histórico)"><input name="ticket" inputMode="decimal" defaultValue={typed(g.rates.ticket, reais)} className={inputCls} /></Field>
          <Field label="Lead para proposta (%)"><input name="leadToProposal" inputMode="decimal" defaultValue={typed(g.rates.leadToProposal, (v) => String(v / 100))} className={inputCls} /></Field>
          <Field label="Proposta para pedido (%)"><input name="proposalToOrder" inputMode="decimal" defaultValue={typed(g.rates.proposalToOrder, (v) => String(v / 100))} className={inputCls} /></Field>
          <button className={buttonCls}>Salvar meta</button>
        </form>
      )}

      {(g.orderList.length > 0 || g.excludedList.length > 0) && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium">Pedidos do mês</summary>
          <Table head={["Pedido", "Fechado em", "Valor", ""]} label="Pedidos do mês">
            {g.orderList.map((o) => (
              <tr key={o.id}>
                <td><Link className="underline" href={`/funil/${o.id}`}>{o.title}</Link></td>
                <td>{date(o.day)}</td><td>{o.netCents === null ? "sem valor" : brl(o.netCents)}</td>
                <td>{editable && (
                  <form action={excludeOrder} className="flex gap-2">
                    <input type="hidden" name="id" value={o.id} />
                    <select name="reason" aria-label={`Motivo para excluir ${o.title}`} className={inputCls}>
                      {Object.entries(EXCLUSION_REASON).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <button className={ghostCls}>Não contar</button>
                  </form>
                )}</td>
              </tr>
            ))}
            {g.excludedList.map((o) => (
              <tr key={o.id}>
                <td><Link className="underline" href={`/funil/${o.id}`}>{o.title}</Link></td>
                <td>Não conta: {EXCLUSION_REASON[o.reason]}</td><td />
                <td><form action={includeOrder}><input type="hidden" name="id" value={o.id} /><button className={ghostCls}>Voltar a contar</button></form></td>
              </tr>
            ))}
          </Table>
        </details>
      )}
    </Card>
  );
}
