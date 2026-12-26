import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { agentDef } from "@/modules/agents/registry";
import type { Evidence } from "@/modules/agents/types";
import { slaStatus } from "@/modules/skills/active";
import { changeTask } from "../actions";
import { TASK_STATUS, TASK_TONE, usd, type TaskStatus } from "../labels";

type Task = {
  id: string; agent: string; title: string; status: TaskStatus; summary: string | null; error: string | null; output: unknown;
  attempts: number; review_note: string | null; created_at: string; started_at: string | null; finished_at: string | null;
  input: { versionId?: string } | null;
};
type Run = {
  id: string; status: string; provider: string | null; model: string | null; tokens: number; cost_micros: number | null;
  source: "ai" | "rules"; summary: string | null; evidence: Evidence[]; actions: { tool: string; ok: boolean }[];
  error: string | null; config_version: number; started_at: string;
};
type Call = { run_id: string; tool: string; ok: boolean; detail: string | null };
const RUN_STATUS: Record<string, string> = { running: "Em execução", ok: "Concluída", error: "Erro", cancelled: "Cancelada" };

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }>;
}) {
  const [{ id }, flash] = await Promise.all([params, searchParams]);
  if (!z.uuid().safeParse(id).success) notFound();
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const [found, runsResult] = await Promise.all([
    supabase.from("agent_tasks")
      .select("id,agent,title,status,summary,error,output,attempts,review_note,created_at,started_at,finished_at,input")
      .eq("workspace_id", workspace.id).eq("id", id).maybeSingle(),
    supabase.from("agent_runs")
      .select("id,status,provider,model,tokens,cost_micros,source,summary,evidence,actions,error,config_version,started_at")
      .eq("workspace_id", workspace.id).eq("task_id", id).order("started_at", { ascending: false }).limit(10),
  ]);
  if (found.error || runsResult.error) throw new Error((found.error ?? runsResult.error)!.message);
  if (!found.data) notFound();
  const task = found.data as Task;
  const runs = runsResult.data as Run[];
  // tool_calls (com detalhe) é da gestão; os demais veem a lista resumida da execução.
  let calls: Call[] | null = null;
  if (role !== "sales" && runs.length) {
    const r = await supabase.from("tool_calls").select("run_id,tool,ok,detail").eq("workspace_id", workspace.id)
      .in("run_id", runs.map((x) => x.id)).order("created_at").limit(500);
    if (r.error) throw new Error(r.error.message);
    calls = r.data as Call[];
  }
  // Tarefa de Skill: o prazo é o SLA da versão executada, em minutos corridos.
  const version = task.input?.versionId
    ? (await supabase.from("skill_versions").select("content").eq("workspace_id", workspace.id).eq("id", task.input.versionId).maybeSingle()).data : null;
  const minutes = (version?.content as { slaMinutes?: number } | undefined)?.slaMinutes;
  const sla = minutes ? slaStatus(task, minutes) : null;
  const def = agentDef(task.agent);
  const toolName = (name: string) => def?.tools.find((t) => t.name === name)?.label ?? name;
  const is = (...statuses: TaskStatus[]) => statuses.includes(task.status);
  const button = (action: string, label: string, cls = ghostCls) => (
    <form action={changeTask}>
      <input type="hidden" name="id" value={task.id} />
      <button className={cls} name="action" value={action}>{label}</button>
    </form>
  );

  return (
    <>
      <PageHeader title={task.title} hint={def?.label ?? task.agent}>
        <Link className={ghostCls} href="/agentes#fila">Voltar à fila</Link>
      </PageHeader>
      <Flash params={flash} />
      <div className="space-y-4">
        <Card title="Situação">
          <p className="text-sm"><Badge tone={TASK_TONE[task.status]}>{TASK_STATUS[task.status]}</Badge> · {task.attempts} tentativa(s){sla?.late && <> · <Badge tone="bad">{sla.open ? "SLA estourado" : "Encerrada fora do SLA"}: {sla.elapsed} de {sla.minutes} min</Badge></>}</p>
          <p className="mt-1 text-sm text-stone-600">
            Criada em {date(task.created_at, workspace.timezone)}
            {task.started_at && ` · iniciada em ${date(task.started_at, workspace.timezone)}`}
            {task.finished_at && ` · encerrada em ${date(task.finished_at, workspace.timezone)}`}
          </p>
          {task.summary && <p className="mt-2 text-sm">{task.summary}</p>}
          {task.error && <p role="alert" className="mt-2 break-words text-sm text-red-900">{task.error}</p>}
          {task.review_note && <p className="mt-2 text-sm">Motivo da reprovação: {task.review_note}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {is("waiting_human") && button("resolve", "Marcar como revisada", buttonCls)}
            {is("queued", "running", "waiting_approval", "waiting_human") && button("cancel", "Cancelar")}
            {is("failed", "cancelled", "rejected", "waiting_human") && button("retry", "Reprocessar")}
            {is("waiting_approval") && role !== "sales" && <Link className={ghostCls} href="/comando/aprovacoes">Ver aprovações</Link>}
          </div>
          {is("done", "waiting_human", "waiting_approval") && (
            <form action={changeTask} className="mt-3 flex flex-wrap items-end gap-2">
              <input type="hidden" name="id" value={task.id} />
              <input type="hidden" name="action" value="reject" />
              <div className="min-w-56 flex-1"><Field label="Motivo para reprovar"><input className={inputCls} name="note" required maxLength={500} /></Field></div>
              <button className={ghostCls}>Reprovar resultado</button>
              <p className="w-full text-xs text-stone-500">Reprovar não desfaz registros já criados.</p>
            </form>
          )}
        </Card>

        {task.output != null && (
          <Card title="Resultado">
            <details>
              <summary className="cursor-pointer text-sm underline">Ver dados do resultado</summary>
              <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-stone-50 p-2 text-xs">{JSON.stringify(task.output, null, 2)}</pre>
            </details>
          </Card>
        )}

        <h2 className="text-lg font-semibold">Execuções</h2>
        {!runs.length && <Empty>Esta tarefa ainda não foi executada.</Empty>}
        {runs.map((run) => {
          const list = calls ? calls.filter((c) => c.run_id === run.id) : run.actions.map((a) => ({ ...a, detail: null }));
          return (
            <Card key={run.id} title={`${date(run.started_at, workspace.timezone)} · ${RUN_STATUS[run.status] ?? run.status}`}>
              <p className="text-sm">{run.source === "ai" ? "Com IA" : "Por regras (sem resposta de IA)"} · configuração v{run.config_version}</p>
              <p className="text-sm text-stone-600">
                Provedor: {run.provider ?? "não informado"} · Modelo: {run.model ?? "não informado"} · Tokens: {run.tokens.toLocaleString("pt-BR")} ·
                Custo estimado: {run.cost_micros === null ? "não informado" : usd(Number(run.cost_micros))}
              </p>
              {run.summary && <p className="mt-2 text-sm">{run.summary}</p>}
              {run.error && <p className="mt-2 break-words text-sm text-red-900">{run.error}</p>}
              <h3 className="mt-3 text-sm font-medium">Evidências</h3>
              {!run.evidence.length ? <p className="text-sm text-stone-600">Nenhuma registrada.</p> : (
                <ul className="list-disc pl-5 text-sm">
                  {run.evidence.map((e, i) => (
                    <li key={i} className="break-words">
                      {e.url && /^https?:\/\//i.test(e.url) ? <a className="underline" href={e.url} target="_blank" rel="noreferrer">{e.label}</a> : e.label}
                      {e.detail && `: ${e.detail}`}
                    </li>
                  ))}
                </ul>
              )}
              <h3 className="mt-3 text-sm font-medium">Ferramentas usadas</h3>
              {!list.length ? <p className="text-sm text-stone-600">Nenhuma.</p> : (
                <ul className="text-sm">
                  {list.map((c, i) => (
                    <li key={i} className="break-words">{toolName(c.tool)}: {c.ok ? "ok" : "recusada ou com erro"}{c.detail && ` (${c.detail})`}</li>
                  ))}
                </ul>
              )}
            </Card>
          );
        })}
      </div>
    </>
  );
}
