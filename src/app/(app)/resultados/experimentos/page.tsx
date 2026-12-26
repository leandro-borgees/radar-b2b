import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { PAGE_SIZE, pageNumber } from "@/modules/crm/util";
import { approvalOf, isApproved, rollbackOf, configOf, DEFAULT_CONFIG, EXPERIMENT_COLS, measureExperiment, METRIC_LABEL, type Experiment } from "@/modules/learning/experiments";
import { createExperiment, runExperiment } from "../actions";
import { pct } from "../view";

const STATUS = { draft: "Rascunho", running: "Em andamento", stopped: "Interrompido", concluded: "Concluído" };
const STEPS: Record<Experiment["status"], [string, string][]> = {
  draft: [["start", "Iniciar"]], running: [["assign", "Atribuir novas oportunidades"], ["conclude", "Concluir"], ["stop", "Interromper"]],
  stopped: [], concluded: [],
};

function rules(e: Experiment) {
  const c = configOf(e);
  return [c.variable && `Variável: ${c.variable}`, c.days && `Período: ${c.days} dias`, c.maxAssignments && `Até ${c.maxAssignments} atribuições`,
    `Para acima de ${c.maxOptOutPct}% de descadastros`, c.segments?.length && `Segmentos: ${c.segments.join(", ")}`,
    c.scoreClasses?.length && `Classes: ${c.scoreClasses.join(", ")}`, "Descadastrados e suprimidos ficam de fora"].filter(Boolean).join(" · ");
}

export default async function Page({ searchParams }: { searchParams: Promise<{ p?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const page = pageNumber(params.p);
  const { data, error } = await supabase.from("experiments").select(EXPERIMENT_COLS).eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false }).range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (error) throw new Error(error.message);
  const list = (data as Experiment[]).slice(0, PAGE_SIZE);
  const results = await Promise.all(list.map(async (e) =>
    e.status === "concluded" && (e.result as { rows?: unknown } | null)?.rows ? e.result as Awaited<ReturnType<typeof measureExperiment>>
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
          <Field label="Variável testada (uma só)"><input name="variable" maxLength={200} className={inputCls} /></Field>
          <Field label="Período (dias)"><input type="number" name="days" min={1} max={365} defaultValue={DEFAULT_CONFIG.days} className={inputCls} /></Field>
          <Field label="Máximo de atribuições"><input type="number" name="maxAssignments" min={1} defaultValue={DEFAULT_CONFIG.maxAssignments} className={inputCls} /></Field>
          <Field label="Parar se descadastros passarem de (%)"><input type="number" name="maxOptOutPct" min={1} max={100} defaultValue={DEFAULT_CONFIG.maxOptOutPct} className={inputCls} /></Field>
          <Field label="Só estes segmentos (vírgula; vazio = todos)"><input name="segments" className={inputCls} /></Field>
          <fieldset className="text-sm"><legend>Só estas classes (nenhuma = todas)</legend>
            {["A", "B", "C"].map((c) => <label key={c} className="mr-3"><input type="checkbox" name="scoreClasses" value={c} /> {c}</label>)}
          </fieldset>
          <div className="self-end"><button className={buttonCls}>Criar</button></div>
        </form>
      </Card>
      <div className="mt-4 space-y-3">
        {!list.length && <Empty>Nenhum experimento registrado.</Empty>}
        {list.map((e, i) => (
          <Card key={e.id} title={`${e.name} (versão ${e.version})`}>
            <p className="text-sm"><Badge>{STATUS[e.status]}</Badge> {METRIC_LABEL[e.metric]}. Hipótese: {e.hypothesis}</p>
            <p className="text-xs text-stone-600">{rules(e)}</p>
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
            {e.status === "draft" && <p className="text-sm">{isApproved(e) ? `Aprovado em ${date(approvalOf(e)!.at, workspace.timezone)}.` : "Aguardando aprovação do proprietário para iniciar."}</p>}
            {rollbackOf(e) && <p className="text-sm">Revertido em {date(rollbackOf(e)!.at, workspace.timezone)}: usar a variante de controle &quot;{rollbackOf(e)!.control}&quot;. Motivo: {rollbackOf(e)!.reason}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              {role === "owner" && e.status === "draft" && !isApproved(e) && (
                <form action={runExperiment}><input type="hidden" name="id" value={e.id} /><input type="hidden" name="step" value="approve" /><button className={buttonCls}>Aprovar</button></form>
              )}
              {role === "owner" && e.status !== "draft" && !rollbackOf(e) && (
                <form action={runExperiment} className="flex flex-wrap gap-2">
                  <input type="hidden" name="id" value={e.id} /><input type="hidden" name="step" value="rollback" />
                  <input name="reason" required minLength={5} maxLength={500} aria-label="Motivo da reversão" placeholder="Motivo da reversão" className={inputCls} />
                  <button className={ghostCls}>Reverter para o controle</button>
                </form>
              )}
              {STEPS[e.status].filter(([step]) => step !== "start" || isApproved(e)).map(([step, text]) => (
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
