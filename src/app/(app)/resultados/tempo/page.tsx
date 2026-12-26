import Link from "next/link";
import { buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { pageNumber, zonedToIso } from "@/modules/crm/util";
import { fetchAll } from "@/modules/reports/fetch";
import { METHODS, parseEntries, summarize, TIME_ACTION, VOID_ACTION, type Run } from "@/modules/reports/time";
import { logTime, voidTime } from "./actions";

const SIZE = 30;
// Só dias que existem e neste século: anos como 0000 ou 9999 vindos da URL derrubavam a consulta.
const isDay = (v?: string) => /^20\d{2}-\d{2}-\d{2}$/.test(v ?? "") && new Date(`${v}T00:00Z`).toJSON()?.slice(0, 10) === v;
type Log = { id: number; action: string; entity_id: string | null; detail: unknown };

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { workspace } = await requireContext(["owner", "commercial_manager"]);
  const sp = await searchParams;
  const now = today(workspace.timezone);
  const to = isDay(sp.ate) ? sp.ate! : now, from = isDay(sp.de) ? sp.de! : `${to.slice(0, 7)}-01`;
  // audit_log só é legível pelo proprietário: leitura pelo servidor, restrita a esta operação e a estas ações.
  const db = adminClient();
  const logs = await fetchAll<Log>((a, b) => db.from("audit_log").select("id,action,entity_id,detail")
    .eq("workspace_id", workspace.id).in("action", [TIME_ACTION, VOID_ACTION]).order("id").range(a, b));
  const entries = parseEntries(logs).filter((e) => e.day >= from && e.day <= to).sort((a, b) => b.day.localeCompare(a.day) || Number(b.id) - Number(a.id));
  const start = zonedToIso(`${from}T00:00`, workspace.timezone)!, end = zonedToIso(`${to}T23:59`, workspace.timezone)!;
  const runs = await fetchAll<Run>((a, b) => db.from("agent_runs").select("started_at,finished_at,cost_micros,source")
    .eq("workspace_id", workspace.id).gte("started_at", start).lte("started_at", end).order("id").range(a, b));
  const s = summarize(entries, runs);
  const page = pageNumber(sp.p);

  return (
    <>
      <PageHeader title="Tempo de operação" hint="Humano: declarado por quem registra. Automatizado: duração medida das execuções.">
        <Link className={ghostCls} href="/resultados">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <Field label="De"><input type="date" name="de" defaultValue={from} className={inputCls} /></Field>
        <Field label="Até"><input type="date" name="ate" defaultValue={to} className={inputCls} /></Field>
        <button className={ghostCls}>Aplicar</button>
      </form>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Card title="Tempo humano">
            <p className="text-sm">{s.human.count} registro(s). Cronometrado: {s.human.timed} min. Estimado: {s.human.estimated} min.</p>
          </Card>
          <Card title="Tempo automatizado">
            <p className="text-sm">{s.automated.runs} execução(ões), {s.automated.seconds} s.
              {s.automated.unfinished > 0 && ` ${s.automated.unfinished} sem término (fora da soma).`}
              {" "}Custo de IA estimado: US$ {(s.automated.costMicros / 1e6).toFixed(4)}
              {s.automated.withoutCost > 0 && ` (${s.automated.withoutCost} execução(ões) sem preço conhecido)`}.</p>
          </Card>
          <Card title="Comparação com o baseline">
            <p className="text-sm">{s.comparison
              ? `Em ${s.comparison.count} registro(s) com baseline declarado: ${s.comparison.minutes} min agora, ${s.comparison.baseline} min antes.`
              : "Sem baseline declarado: não há o que comparar."}</p>
          </Card>
        </div>
        <Card title="Registrar tempo">
          <form action={logTime} className="grid gap-3 sm:grid-cols-3">
            <Field label="Data"><input className={inputCls} type="date" name="day" defaultValue={now} required /></Field>
            <Field label="Atividade ou tarefa"><input className={inputCls} name="activity" required maxLength={80} placeholder="Responder leads" /></Field>
            <Field label="Minutos"><input className={inputCls} type="number" name="minutes" min={1} max={1440} required /></Field>
            <Field label="Método">
              <select className={inputCls} name="method">{Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </Field>
            <Field label="Intervenção necessária"><input className={inputCls} name="intervention" maxLength={200} /></Field>
            <Field label="Resultado"><input className={inputCls} name="result" maxLength={200} /></Field>
            <Field label="Baseline: minutos sem o sistema (opcional)"><input className={inputCls} type="number" name="baselineMinutes" min={1} max={1440} /></Field>
            <div className="self-end"><button className={buttonCls}>Registrar</button></div>
          </form>
        </Card>
        {!entries.length ? <Empty>Nenhum tempo registrado no período.</Empty> : (
          <>
            <Table head={["Atividade", "Registros", "Minutos"]}>
              {s.activities.map((a) => <tr key={a.activity}><td>{a.activity}</td><td>{a.count}</td><td>{a.minutes}</td></tr>)}
            </Table>
            <Table head={["Data", "Atividade", "Minutos", "Método", "Baseline", "Intervenção", "Resultado", ""]}>
              {entries.slice((page - 1) * SIZE, page * SIZE).map((e) => (
                <tr key={e.id}><td>{e.day}</td><td>{e.activity}</td><td>{e.minutes}</td><td>{METHODS[e.method]}</td>
                  <td>{e.baselineMinutes ?? "—"}</td><td>{e.intervention || "—"}</td><td>{e.result || "—"}</td>
                  <td><form action={voidTime}><input type="hidden" name="id" value={e.id} /><button className={ghostCls}>Estornar</button></form></td></tr>
              ))}
            </Table>
            <Pagination page={page} hasNext={entries.length > page * SIZE} base={`/resultados/tempo?de=${from}&ate=${to}`} />
          </>
        )}
      </div>
    </>
  );
}
