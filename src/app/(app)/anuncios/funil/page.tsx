import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { loadFreshness } from "@/modules/ads/freshness";
import { Freshness } from "../freshness";
import { FUNNEL, loadFunnel } from "@/modules/ads/funnel";
import { parsePeriod } from "@/modules/reports/data";

const money = (v: number | null) => (v === null ? "desconhecido" : brl(v));
const num = (v: number | null) => (v === null ? "desconhecido" : v.toLocaleString("pt-BR"));
const pct = (v: number | null) => (v === null ? "desconhecido" : `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`);

export default async function Page({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string; modelo?: string; janela?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const period = parsePeriod(sp, workspace.timezone);
  const model = sp.modelo === "last" ? "last" : "first";
  const windowDays = ["30", "60", "90"].includes(sp.janela ?? "") ? Number(sp.janela) : null;
  const [data, campaigns, connections, fresh] = await Promise.all([
    loadFunnel(supabase, workspace.id, role, period, workspace.timezone, model, new Date(), windowDays),
    supabase.from("campaigns").select("external_id,name").eq("workspace_id", workspace.id),
    supabase.from("connections").select("id,display_name,status,last_checked_at").eq("workspace_id", workspace.id)
      .in("provider", ["google_ads", "instagram_ads"]),
    loadFreshness(supabase, workspace.id, today(workspace.timezone)),
  ]);
  const name = (id: string) => campaigns.data?.find((c) => c.external_id === id)?.name ?? `Campanha ${id}`;

  return (
    <>
      <PageHeader title="Funil até o pedido" hint="Por campanha: do anúncio ao pedido válido. O que não se sabe aparece como desconhecido, nunca como zero.">
        <Link className={ghostCls} href="/anuncios">Voltar</Link>
      </PageHeader>
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <Field label="De"><input type="date" name="de" defaultValue={period.from} className={inputCls} /></Field>
        <Field label="Até"><input type="date" name="ate" defaultValue={period.to} className={inputCls} /></Field>
        <Field label="Atribuição">
          <select name="modelo" defaultValue={model} className={inputCls}><option value="first">Primeira interação</option><option value="last">Última interação</option></select>
        </Field>
        <Field label="Janela até o pedido">
          <select name="janela" defaultValue={windowDays ?? ""} className={inputCls}>
            <option value="">Sem limite</option>
            {[30, 60, 90].map((d) => <option key={d} value={d}>{d} dias</option>)}
          </select>
        </Field>
        <button className={buttonCls}>Ver</button>
      </form>
      <p className="mb-3 text-sm text-stone-600">
        Contas: {connections.data?.length ? connections.data.map((c) =>
          `${c.display_name} (${c.status === "connected" ? "conectada" : c.status === "demo" ? "demonstração" : "não conectada"}${c.last_checked_at ? `, conferida em ${date(c.last_checked_at, workspace.timezone)}` : ""})`).join("; ") : "nenhuma conta de anúncios configurada."}
      </p>
      <p className="mb-3 text-sm text-stone-600">
        Atribuição: contam os leads que entraram no período, pela {model === "first" ? "primeira" : "última"} interação. O pedido conta para a campanha
        {windowDays ? ` se fechado em até ${windowDays} dias da entrada do lead` : " quando fechar, sem limite de dias"}.
        {data.outsideWindow > 0 && ` ${data.outsideWindow} pedido(s) do período ficaram fora da janela.`}
      </p>
      <Freshness rows={fresh} timeZone={workspace.timezone} />
      {!data.can.pipeline && <p className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">Seu papel não vê o CRM: leads, orçamentos e pedidos aparecem como desconhecidos.</p>}
      {data.paidWithoutCampaign > 0 && (
        <p className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          {data.paidWithoutCampaign} lead(s) de anúncio sem campanha reconhecida: o custo por lead abaixo fica maior que o real. Confira os UTMs.
        </p>
      )}
      {data.can.pipeline && <p className="mb-3 text-sm text-stone-600">{data.unknownOrigin} lead(s) de origem desconhecida no período (fora das campanhas).</p>}
      {data.rows.length ? (
        <div className="space-y-4">
          {data.rows.map((r) => {
            const i = r.indicators, crm = <T,>(v: T) => (data.can.pipeline ? v : null);
            return (
              <Card key={r.campaign} title={name(r.campaign)}>
                <Table head={["Gasto", "Impressões", "CTR", "CPC", "Leads válidos", "Qualificados", "Orçados", "Pedidos"]}>
                  <tr>
                    <td>{r.currency && r.currency !== "BRL" ? `em ${r.currency} (não somado)` : money(i.adSpendCents)}</td>
                    <td>{num(r.impressions)}</td><td>{pct(r.ctr)}</td><td>{money(r.cpcCents)}</td>
                    <td>{num(crm(i.leads))}</td><td>{num(crm(i.qualified))}</td><td>{num(r.quoted)}</td><td>{num(crm(i.won))}</td>
                  </tr>
                </Table>
                <p className="mt-2 text-sm">
                  CPL {money(crm(i.cplCents))} · Custo por qualificado {money(crm(i.cpqlCents))} · CAC {money(crm(i.cacCents))} ·
                  Receita {money(crm(i.revenueCents))} · Margem {money(crm(i.marginCents))} ·
                  ROAS {crm(i.roas) === null ? "desconhecido" : i.roas!.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}
                </p>
                {r.diagnoses.map((d) => (
                  <details key={d.kind} className="mt-2 text-sm">
                    <summary className="cursor-pointer">
                      {d.title} <Badge tone={d.confidence === "insufficient" ? "neutral" : "warn"}>amostra {d.sample}</Badge>
                    </summary>
                    <ul className="ml-4">{Object.entries(d.evidence).map(([k, v]) => <li key={k}>{k.replace(/_/g, " ")}: {String(v)}</li>)}</ul>
                  </details>
                ))}
              </Card>
            );
          })}
        </div>
      ) : <Empty>Sem campanhas com métricas ou leads no período. Importe métricas em Desempenho e conversões.</Empty>}
      <p className="mt-4 text-sm text-stone-600">
        Mínimos por etapa: {FUNNEL.impressions} impressões, {FUNNEL.clicks} cliques, {FUNNEL.leads} leads, {FUNNEL.qualified} qualificados, {FUNNEL.quoted} orçamentos maduros ({FUNNEL.maturityDays} dias).
        Mudanças de verba ou status continuam só em <Link className="underline" href="/anuncios/autorizacoes">Autorizações</Link>.
      </p>
    </>
  );
}
