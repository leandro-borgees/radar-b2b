import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { PAGE_SIZE, pageNumber } from "@/modules/crm/util";
import { EXPERIMENT_COLS, measureExperiment, METRIC_LABEL, type Experiment } from "@/modules/learning/experiments";
import { createExperiment, runExperiment } from "../actions";
import { pct } from "../view";

const STATUS = { draft: "Rascunho", running: "Em andamento", stopped: "Interrompido", concluded: "Concluído" };
const STEPS: Record<Experiment["status"], [string, string][]> = {
  draft: [["start", "Iniciar"]], running: [["assign", "Atribuir novas oportunidades"], ["conclude", "Concluir"], ["stop", "Interromper"]],
  stopped: [], concluded: [],
};

export default async function Page({ searchParams }: { searchParams: Promise<{ p?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const page = pageNumber(params.p);
  const { data, error } = await supabase.from("experiments").select(EXPERIMENT_COLS).eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false }).range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (error) throw new Error(error.message);
  const list = (data as Experiment[]).slice(0, PAGE_SIZE);
  const results = await Promise.all(list.map(async (e) =>
    e.status === "concluded" && e.result ? e.result as Awaited<ReturnType<typeof measureExperiment>>
      : e.status === "draft" ? null : measureExperiment(supabase, workspace.id, e)));

  return (
    <>
      <PageHeader title="Experimentos" hint="Um experimento iniciado não muda: para alterar, crie outro com o mesmo nome (nova versão).">
        <Link className={ghostCls} href="/resultados">Voltar aos resultados</Link>
      </PageHeader>
      <Flash params={params} />
      <Card title="Novo experimento">
        <form action={createExperiment} className="grid gap-3 md:grid-cols-2">
          <Field label="Nome"><input name="name" required maxLength={120} className={inputCls} /></Field>
          <Field label="Métrica">
            <select name="metric" className={inputCls}>{Object.entries(METRIC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </Field>
          <Field label="Hipótese (ainda não é fato)"><textarea name="hypothesis" required rows={3} className={inputCls} /></Field>
          <Field label="Variantes (uma por linha)"><textarea name="variants" required rows={3} className={inputCls} /></Field>
          <Field label="Mínimo por variante"><input type="number" name="min_sample" min={1} defaultValue={30} className={inputCls} /></Field>
          <div className="self-end"><button className={buttonCls}>Criar</button></div>
        </form>
      </Card>
      <div className="mt-4 space-y-3">
        {!list.length && <Empty>Nenhum experimento registrado.</Empty>}
        {list.map((e, i) => (
          <Card key={e.id} title={`${e.name} (versão ${e.version})`}>
            <p className="text-sm"><Badge>{STATUS[e.status]}</Badge> {METRIC_LABEL[e.metric]}. Hipótese: {e.hypothesis}</p>
            {results[i] ? (
              <>
                <Table head={["Variante", "Atribuídas", "Sucessos", "Taxa", "Intervalo 95%"]}>
                  {results[i].rows.map((r) => (
                    <tr key={r.variant}>
                      <td>{r.variant}</td><td>{r.n}</td><td>{r.successes}</td><td>{r.rate === null ? "sem dados" : pct(r.rate)}</td>
                      <td>{r.interval ? `${pct(r.interval[0])} a ${pct(r.interval[1])}` : "sem dados"}</td>
                    </tr>
                  ))}
                </Table>
                <p className="mt-2 text-sm">{results[i].verdict}{e.status === "running" && " (parcial: não decida antes de concluir)"}</p>
              </>
            ) : <p className="text-sm">Variantes: {e.variants.join(" | ")}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              {STEPS[e.status].map(([step, text]) => (
                <form key={step} action={runExperiment}>
                  <input type="hidden" name="id" value={e.id} /><input type="hidden" name="step" value={step} />
                  <button className={ghostCls}>{text}</button>
                </form>
              ))}
            </div>
          </Card>
        ))}
      </div>
      <Pagination page={page} hasNext={data.length > PAGE_SIZE} base="/resultados/experimentos" />
      <p className="mt-3 text-xs text-stone-600">A variante sorteada é aplicada por quem aborda; o Radar não altera mensagens nem envia nada.</p>
    </>
  );
}
