import { buttonCls, Card, Empty, ghostCls, Table } from "@/components/ui";
import type { ReportContent } from "@/modules/learning/report";
import { brl, date } from "@/lib/format";
import { generateReport } from "./actions";

const KIND: Record<string, string> = { daily: "Diário", weekly: "Semanal", monthly: "Mensal" };
export type StoredReport = { id: string; kind: string; period_start: string; content: Partial<ReportContent> };

export function DirectorReports({ reports }: { reports: StoredReport[] }) {
  return (
    <Card title="Relatórios do diretor">
      <div className="mb-3 flex flex-wrap gap-2">
        {(["weekly", "monthly"] as const).map((k) => (
          <form key={k} action={generateReport}>
            <input type="hidden" name="kind" value={k} />
            <button className={buttonCls}>Gerar {KIND[k].toLowerCase()}</button>
          </form>
        ))}
      </div>
      {!reports.length && <Empty>Nenhum relatório gravado.</Empty>}
      {reports.map((r) => (
        <details key={r.id} className="border-t border-stone-100 py-2">
          <summary className="cursor-pointer text-sm font-medium">
            {KIND[r.kind] ?? r.kind}: {date(r.period_start)}{r.content.to ? ` a ${date(r.content.to)}` : ""}
          </summary>
          {r.content.facts ? (
            <div className="mt-2 space-y-2 text-sm">
              <Table head={["Fato", "Valor"]}>
                {r.content.facts.map((f) => (
                  <tr key={f.label}><td>{f.label}</td><td>{f.value === null ? "não informado" : f.unit === "cents" ? brl(f.value) : f.value}</td></tr>
                ))}
              </Table>
              <ul className="list-disc pl-5">{r.content.highlights?.map((h) => <li key={h}>{h}</li>)}</ul>
              <p>{r.content.scenario}</p>
              <a className={ghostCls} href={`/relatorios/export?relatorio=${r.id}`}>Exportar CSV</a>
            </div>
          ) : <p className="mt-2 text-sm">Relatório em outro formato (plano do dia): veja em Agentes.</p>}
        </details>
      ))}
    </Card>
  );
}
