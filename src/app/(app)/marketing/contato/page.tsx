import Link from "next/link";
import { buttonCls, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { loadContactChannels, type ChannelRow } from "@/modules/marketing/contact-channels";
import { parsePeriod } from "@/modules/reports/data";

const COLUMNS: [string, (r: ChannelRow) => React.ReactNode][] = [
  ["Preparados", (r) => r.prepared], ["Agendados", (r) => r.scheduled], ["Simulados (nada saiu)", (r) => r.simulated],
  ["Enviados de fato", (r) => r.sent], ["Entregues", (r) => r.delivered], ["Feitos à mão", (r) => r.manual],
  ["Recusados", (r) => r.refused], ["Falhas", (r) => r.failed], ["Incertos", (r) => r.uncertain], ["Recebidos", (r) => r.inbound],
  ["Oportunidades contatadas", (r) => r.contacted], ["Responderam", (r) => r.replied], ["Cotadas", (r) => r.quoted], ["Ganhas", (r) => r.won],
  ["Custo mensal configurado", (r) => (r.monthlyCostCents === null ? "não informado" : brl(r.monthlyCostCents))],
];

export default async function Page({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const period = parsePeriod(sp, workspace.timezone);
  const rows = await loadContactChannels(supabase, workspace.id, period, workspace.timezone);
  return (
    <>
      <PageHeader title="Canais de contato" hint={`Mensagens de ${date(period.from)} a ${date(period.to)}.`}>
        <Link className={ghostCls} href="/marketing">Canais e atribuição</Link>
      </PageHeader>
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <label className="text-sm">De<input type="date" name="de" defaultValue={period.from} className={inputCls + " md:w-44"} /></label>
        <label className="text-sm">Até<input type="date" name="ate" defaultValue={period.to} className={inputCls + " md:w-44"} /></label>
        <button className={buttonCls}>Filtrar</button>
      </form>
      <Table label="Métricas por canal de contato" head={["Canal", ...COLUMNS.map(([label]) => label)]}>
        {rows.map((r) => (
          <tr key={r.channel}>
            <th scope="row" className="whitespace-nowrap px-3 py-2 text-left font-medium">{r.label}</th>
            {COLUMNS.map(([label, value]) => <td key={label} className="tabular-nums">{value(r)}</td>)}
          </tr>
        ))}
      </Table>
      <p className="mt-3 text-sm text-stone-600">
        Cotadas e ganhas contam oportunidades que receberam contato real no canal antes da cotação ou da venda; a mesma venda pode aparecer em
        mais de um canal. Simulações ficam fora dessas contas. O custo é o valor mensal informado em Configurar canais, sem rateio por
        mensagem; tarifas do provedor não são importadas.
      </p>
    </>
  );
}
