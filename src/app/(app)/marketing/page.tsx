import Link from "next/link";
import { Badge, Card, Empty, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { channelDef } from "@/modules/marketing/channels";
import { DEFINITIONS, UNIDENTIFIED, type Indicators } from "@/modules/marketing/report";
import { loadAttribution } from "@/modules/marketing/report-data";
import { parsePeriod } from "@/modules/reports/data";
import { fetchAll } from "@/modules/reports/fetch";

const NA = <span className="text-muted">não disponível</span>;
const money = (v: number | null) => (v === null ? NA : brl(v));
/** Valor com o denominador visível. */
const per = (value: React.ReactNode, base: string) => <>{value}<span className="block text-xs text-muted">{base}</span></>;
const cells = (r: Indicators) => [
  money(r.spendCents), r.leads, r.qualified, r.won, money(r.revenueCents), money(r.marginCents),
  per(money(r.cplCents), `÷ ${r.leads} leads`), per(money(r.cpqlCents), `÷ ${r.qualified} qualificados`),
  per(money(r.cacCents), `÷ ${r.customers} clientes`),
  r.closeRate === null ? NA : `${(r.closeRate * 100).toFixed(1).replace(".", ",")}%`,
  per(r.roas === null ? NA : `${r.roas.toFixed(2).replace(".", ",")}x`,
    r.adSpendCents === null ? "sem gasto de mídia" : `÷ ${brl(r.adSpendCents)} de mídia`),
  money(r.contributionCents),
];
const gaps = (r: Indicators) => r.gaps.length > 0 && <span className="block text-xs text-amber-900">Falta: {r.gaps.join("; ")}</span>;
const HEAD = ["Gasto", "Leads", "Qualificados", "Vendas", "Receita", "Margem", "Custo por lead", "Custo por qualificado", "Custo por cliente", "Fechamento", "Retorno de mídia", "Contribuição"];
const label = (key: string) => (key === UNIDENTIFIED ? "Sem canal identificado" : channelDef(key)?.label ?? key);

export default async function Page({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string; modelo?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const period = parsePeriod(sp, workspace.timezone);
  const model = sp.modelo === "ultima" ? "last" : "first";
  const report = await loadAttribution(supabase, workspace.id, role, period, workspace.timezone, model);
  const campaigns = await fetchAll<{ external_id: string | null; name: string; connection_id: string | null }>((a, b) =>
    supabase.from("campaigns").select("external_id,name,connection_id").eq("workspace_id", workspace.id).order("id").range(a, b));
  const accounts = await fetchAll<{ id: string; display_name: string }>((a, b) =>
    supabase.from("connections").select("id,display_name").eq("workspace_id", workspace.id).order("id").range(a, b));
  const campaign = (id: string) => {
    const c = campaigns.find((x) => x.external_id === id);
    return { name: c?.name ?? id, account: accounts.find((a) => a.id === c?.connection_id)?.display_name ?? "não informada" };
  };

  return (
    <>
      <PageHeader title="Canais e atribuição" hint={`Leads criados de ${date(period.from)} a ${date(period.to)}.`}>
        <Link className={ghostCls} href="/marketing/contato">Canais de contato</Link>
        <Link className={ghostCls} href="/marketing/canais">Configurar canais</Link>
        <Link className={ghostCls} href="/marketing/materiais">Materiais gratuitos</Link>
      </PageHeader>
      <form className="mb-4 flex flex-wrap gap-2">
        <input type="date" name="de" defaultValue={period.from} aria-label="De" className={inputCls + " md:w-44"} />
        <input type="date" name="ate" defaultValue={period.to} aria-label="Até" className={inputCls + " md:w-44"} />
        <select name="modelo" defaultValue={sp.modelo ?? "primeira"} aria-label="Modelo de atribuição" className={inputCls + " md:w-52"}>
          <option value="primeira">Primeira interação</option>
          <option value="ultima">Última interação</option>
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!report.can.pipeline && <p className="mb-3 text-sm text-amber-900">Seu papel não vê oportunidades: leads e vendas não são exibidos.</p>}
      {!report.can.finance && <p className="mb-3 text-sm text-amber-900">Sem permissão financeira: receita, margem, retorno de mídia e contribuição não disponíveis.</p>}
      {report.untouched > 0 && <p className="mb-3 text-sm text-amber-900">{report.untouched} lead(s) sem interação registrada: mantida a primeira origem.</p>}
      {report.demo && <p className="mb-3 text-sm"><Badge tone="warn">Há métricas de demonstração no período: ficaram fora das somas</Badge></p>}
      {report.foreign > 0 && <p className="mb-3 text-sm text-amber-900">{report.foreign} linha(s) de gasto em outra moeda ficaram fora das somas.</p>}

      {report.can.pipeline && (
        <>
          <Card title="Total">
            <Table head={HEAD}><tr>{cells(report.total).map((v, i) => <td key={i}>{v}</td>)}</tr></Table>
            {gaps(report.total)}
          </Card>
          <div className="mt-4">
            <Card title="Por canal">
              {report.channels.length ? (
                <Table head={["Canal", ...HEAD]}>
                  {report.channels.map((r) => (
                    <tr key={r.channel}>
                      <td>{label(r.channel)}{r.unmatched && <span className="block text-xs text-amber-900">há leads sem campanha reconhecida</span>}{gaps(r)}</td>
                      {cells(r).map((v, i) => <td key={i}>{v}</td>)}
                    </tr>
                  ))}
                </Table>
              ) : <Empty>Nenhum lead ou gasto no período.</Empty>}
            </Card>
          </div>
          <div className="mt-4">
            <Card title="Por conta e campanha (só gasto de mídia)">
              {report.campaigns.length ? (
                <Table head={["Campanha", "Conta", ...HEAD]}>
                  {report.campaigns.map((r) => (
                    <tr key={r.campaign}>
                      <td>{campaign(r.campaign).name}{gaps(r)}</td>
                      <td>{campaign(r.campaign).account}</td>
                      {cells(r).map((v, i) => <td key={i}>{v}</td>)}
                    </tr>
                  ))}
                </Table>
              ) : <Empty>Nenhuma campanha identificada no período.</Empty>}
            </Card>
          </div>
        </>
      )}
      <div className="mt-4">
        <Card title="Definições">
          <dl className="space-y-1 text-sm">
            {DEFINITIONS.map(([term, text]) => <div key={term}><dt className="inline font-medium">{term}: </dt><dd className="inline">{text}</dd></div>)}
          </dl>
          <p className="mt-2 text-sm text-muted">
            Tempo operacional por lead não é medido ainda. O gasto da Meta importado cobre só o Instagram; os dias seguem o fuso de cada conta.
          </p>
        </Card>
      </div>
    </>
  );
}
