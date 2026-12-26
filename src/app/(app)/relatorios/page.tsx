import { Badge, buttonCls, Card, Empty, Field, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { Flash } from "@/components/ui";
import { DirectorReports, type StoredReport } from "./director";
import { requireContext } from "@/lib/auth";
import { loadReport, parsePeriod } from "@/modules/reports/data";
import { CHANNEL, money, percent, Stat } from "./view";

export default async function Page({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string; ok?: string; erro?: string }> }) {
  const query = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "finance", "media"]);
  const p = parsePeriod(query, workspace.timezone);
  const r = await loadReport(supabase, workspace.id, role, p, workspace.timezone);
  const manages = role === "owner" || role === "commercial_manager";
  const stored = manages ? await supabase.from("director_reports").select("id,kind,period_start,content")
    .eq("workspace_id", workspace.id).order("period_start", { ascending: false }).limit(12) : null;
  if (stored?.error) throw new Error(stored.error.message);
  const total = r.spendByChannel.reduce((t, s) => t + s.costCents, 0);
  const spendTable = (title: string, rows: typeof r.spendByChannel) => (
    <Card title={title}>
      {!rows.length ? <Empty>Sem métricas de anúncios no período.</Empty> : (
        <Table head={["Nome", "Investimento", "Cliques", "Impressões"]}>
          {rows.slice(0, 50).map((s) => (
            <tr key={s.key}><td>{CHANNEL[s.key] ?? s.key} {s.demo && <Badge tone="warn">demonstração</Badge>}</td>
              <td>{money(s.costCents)}</td><td>{s.clicks}</td><td>{s.impressions}</td></tr>
          ))}
        </Table>
      )}
    </Card>
  );
  return (
    <>
      <PageHeader title="Relatórios" hint="Período pela data no fuso da operação.">
        {r.can.finance && <a className={ghostCls} href={`/relatorios/export?de=${p.from}&ate=${p.to}`}>Exportar CSV</a>}
      </PageHeader>
      <Flash params={query} />
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <Field label="De"><input type="date" name="de" defaultValue={p.from} className={inputCls} /></Field>
        <Field label="Até"><input type="date" name="ate" defaultValue={p.to} className={inputCls} /></Field>
        <button className={buttonCls}>Aplicar</button>
      </form>
      {r.demo && <p className="mb-3"><Badge tone="warn">Há dados de demonstração nos valores de mídia e nos resultados após mídia</Badge></p>}
      {r.foreignCurrency > 0 && <p className="mb-3 text-sm">{r.foreignCurrency} linhas em outra moeda ficaram fora das somas.</p>}
      <div className="space-y-4">
        <div className="grid gap-3 md:grid-cols-3">
          {r.can.media && <Stat label="Investimento em mídia" value={money(total)} />}
          {r.can.pipeline && <>
            <Stat label="Pedidos ganhos" value={r.result.orders} hint={r.can.finance ? `${r.result.withoutValue} sem proposta aprovada` : undefined} />
            <Stat label="Taxa de qualificação" value={percent(r.qualificationRate)} hint={`${r.entered} oportunidades novas`} />
          </>}
          {r.response && <Stat label="Tempo mediano de 1ª resposta"
            value={r.response.medianMinutes === null ? "—" : `${Math.round(r.response.medianMinutes)} min`}
            hint={`${r.response.answered} respondidas, ${r.response.unanswered} sem resposta`} />}
          {r.can.finance && <>
            <Stat label="Valor fechado" value={money(r.result.closedCents)} />
            <Stat label="Recebido" value={money(r.receivedCents)} hint="Caixa do período, de vendas de qualquer data" />
            <Stat label="Margem de contribuição antes da mídia" value={money(r.result.marginCents)} hint={`${r.result.withoutCost} vendas sem custo, fora da margem`} />
            <Stat label="Vendas sem atribuição" value={r.result.unattributedOrders} hint={money(r.result.unattributedCents)} />
          </>}
        </div>
        {r.can.pipeline && (
          <Card title="Previsão (não é receita nem lucro)">
            <p className="text-sm">{r.proposals.count} propostas publicadas e válidas hoje, somando {money(r.proposals.cents)}.</p>
          </Card>
        )}
        {r.can.media && <>{spendTable("Investimento por canal", r.spendByChannel)}{spendTable("Por campanha e criativo", r.spendByCreative)}</>}
        {r.can.pipeline && (
          <Card title="Oportunidades novas por origem">
            {!r.origins.length ? <Empty>Sem oportunidades no período.</Empty> : (
              <Table head={["Origem", "Oportunidades", "Parcela do total"]}>{r.origins.map(([k, n]) => (
                <tr key={k}><td>{k === "unknown" ? "Dado ausente" : CHANNEL[k] ?? k}</td><td>{n}</td><td>{n} de {r.entered} ({percent(n / r.entered)})</td></tr>
              ))}</Table>
            )}
          </Card>
        )}
        {r.can.finance && (
          <Card title="Coortes por mês de entrada">
            {!r.cohorts.length ? <Empty>Sem dados no período.</Empty> : (
              <Table head={["Mês", "Oport.", "Qualif.", "Ganhas", "Fechado", "Margem", "Mídia", "Margem paga após mídia"]}>
                {r.cohorts.map((c) => (
                  <tr key={c.month}>
                    <td>{c.month.split("-").reverse().join("/")} {c.demo && <Badge tone="warn">demo</Badge>}</td>
                    <td>{c.opportunities}</td><td>{c.qualified}</td><td>{c.won}</td><td>{money(c.closedCents)}</td>
                    <td>{money(c.marginCents)}</td><td>{money(c.spendCents)}</td><td>{money(c.afterMediaCents)}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        )}
        {stored && <DirectorReports reports={stored.data as StoredReport[]} />}
        <Card title="Como ler as métricas">
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>Valor fechado: propostas aprovadas de oportunidades ganhas no período, menos cancelamentos e descontos lançados.</li>
            <li>Margem de contribuição: valor fechado menos o maior entre custo orçado e realizado. Não desconta impostos nem despesas fixas; não é lucro.</li>
            <li>Margem paga após mídia: margem das oportunidades de anúncios que entraram no mês menos a mídia do mesmo mês. Meses recentes ainda amadurecem. Fica em branco se faltar valor ou custo de alguma venda paga. Meses cortados pelo período consideram só os dias escolhidos.</li>
            <li>Taxa de qualificação: oportunidades novas do período que já foram qualificadas.</li>
            <li>Primeira resposta: primeira mensagem recebida no período até a resposta seguinte na mesma conversa.</li>
          </ul>
        </Card>
      </div>
    </>
  );
}
