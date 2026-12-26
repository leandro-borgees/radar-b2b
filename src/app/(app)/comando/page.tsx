import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { agentDef } from "@/modules/agents/registry";
import { describeApproval, loadLookups } from "@/modules/agents/approval-view";
import type { Budget, Priority, WeekPlan } from "@/modules/agents/plan";
import { dailyLimit } from "@/modules/agents/budget";
import { adminClient } from "@/lib/supabase/admin";
import { pauseStatus } from "@/modules/ads/emergency-pause";
import { covers, emergencyState } from "@/modules/maintenance/emergency";
import { heldCount } from "@/modules/maintenance/resume";
import { fetchAll } from "@/modules/reports/fetch";
import { PAUSE_NOTE, TASK_STATUS, TASK_TONE, usd, type TaskStatus } from "../agentes/labels";
import { completeTask, generatePlan, revokeAll, setPause } from "./actions";
import { EmergencyCard } from "./emergency-card";
import { BriefingCard } from "./briefing-card";
import { APPROVAL_COLUMNS, ApprovalItem, type Approval } from "./approval";
import { CycleCard, type CycleRun, type CycleTask } from "./cycle-card";
import { WeekCard } from "./week-card";

type Task = { id: string; agent: string; title: string; status: TaskStatus; summary: string | null; error: string | null; created_at: string };
type Plan = { period_start: string; content: { priorities?: Priority[]; budget?: Budget; risks?: string[]; note?: string | null; week?: WeekPlan } };
// A pausa de campanhas durante a emergência faz várias chamadas ao provedor.
export const maxDuration = 300;
const TASK_COLUMNS = "id,agent,title,status,summary,error,created_at";

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const manager = role === "owner" || role === "commercial_manager";
  const owner = role === "owner";
  const day = today(workspace.timezone);
  const tasks = (statuses: TaskStatus[]) => supabase.from("agent_tasks").select(TASK_COLUMNS, { count: "exact" })
    .eq("workspace_id", workspace.id).in("status", statuses).order("created_at", { ascending: false }).limit(8);

  const [settings, approvals, waiting, executed, failed, sources, plan, usage, todo] = await Promise.all([
    supabase.from("radar_settings").select("automations_paused,ai_monthly_token_limit,channels").eq("workspace_id", workspace.id).maybeSingle(),
    manager ? supabase.from("approvals").select(APPROVAL_COLUMNS, { count: "exact" }).eq("workspace_id", workspace.id)
      .eq("status", "pending").gt("expires_at", new Date().toISOString()).order("expires_at").limit(5) : null,
    tasks(["waiting_human", "waiting_approval"]),
    tasks(["done", "rejected"]),
    tasks(["failed"]),
    supabase.from("signal_sources").select("id", { count: "exact", head: true }).eq("workspace_id", workspace.id).eq("health", "error"),
    manager ? supabase.from("director_reports").select("period_start,content").eq("workspace_id", workspace.id).eq("kind", "daily")
      .order("period_start", { ascending: false }).limit(1).maybeSingle() : null,
    // ai_usage só é legível pelo proprietário; o mês começa como em reserve_ai_tokens.
    owner ? fetchAll<{ tokens: number; cost_micros: number | null }>((a, b) => supabase.from("ai_usage").select("tokens,cost_micros")
      .eq("workspace_id", workspace.id).gte("created_at", `${today().slice(0, 7)}-01T00:00:00-03:00`).order("id").range(a, b)) : null,
    supabase.from("tasks").select("id,title,due_at,opportunity_id,dedupe_key", { count: "exact" }).eq("workspace_id", workspace.id)
      .is("done_at", null).order("due_at", { ascending: true, nullsFirst: false }).limit(10),
  ]);
  const error = settings.error ?? approvals?.error ?? waiting.error ?? executed.error ?? failed.error ?? sources.error ?? plan?.error ?? todo.error;
  if (error) throw new Error(error.message);

  const CYCLE_COLUMNS = "id,agent,title,status,summary,error,depends_on,created_at,started_at,finished_at,output";
  const cycleRoot = await supabase.from("agent_tasks").select(CYCLE_COLUMNS).eq("workspace_id", workspace.id)
    .eq("kind", "director.cycle").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (cycleRoot.error) throw new Error(cycleRoot.error.message);
  const root = cycleRoot.data as CycleTask | null;
  const cycleNodes = root ? await supabase.from("agent_tasks").select(CYCLE_COLUMNS).eq("workspace_id", workspace.id)
    .eq("parent_task_id", root.id).order("created_at").limit(40) : null;
  if (cycleNodes?.error) throw new Error(cycleNodes.error.message);
  const nodes = (cycleNodes?.data ?? []) as CycleTask[];
  const cycleRuns = root ? await supabase.from("agent_runs").select("task_id,tokens,cost_micros").eq("workspace_id", workspace.id)
    .in("task_id", [root.id, ...nodes.map((n) => n.id)]).limit(200) : null;
  if (cycleRuns?.error) throw new Error(cycleRuns.error.message);
  const perDay = owner ? await dailyLimit(supabase, workspace.id) : null;

  const paused = Boolean(settings.data?.automations_paused);
  const emergency = await emergencyState(supabase, workspace.id);
  const held = owner && emergency.available ? await heldCount(adminClient(), workspace.id) : 0;
  const campaigns = owner && covers(emergency.channels, "ads") ? await pauseStatus(adminClient(), workspace.id) : [];
  const pending = (approvals?.data ?? []) as Approval[];
  const lookups = await loadLookups(supabase, workspace.id, pending);
  const report = (plan?.data ?? null) as Plan | null;
  const priorities = report?.content.priorities ?? [];
  const tokens = usage?.reduce((n, u) => n + u.tokens, 0) ?? 0;
  const cost = usage?.reduce((n, u) => n + Number(u.cost_micros ?? 0), 0) ?? 0;
  const unpriced = usage?.filter((u) => u.cost_micros === null && u.tokens > 0).length ?? 0;

  const list = (rows: Task[], empty: string) => !rows.length ? <Empty>{empty}</Empty> : (
    <ul className="divide-y divide-stone-100">
      {rows.map((t) => (
        <li key={t.id} className="py-2 text-sm">
          <Link className="font-medium underline" href={`/agentes/${t.id}`}>{t.title}</Link>{" "}
          <Badge tone={TASK_TONE[t.status]}>{TASK_STATUS[t.status]}</Badge>
          <p className="text-stone-600">{agentDef(t.agent)?.label ?? t.agent} · {date(t.created_at, workspace.timezone)}</p>
          {(t.error || t.summary) && <p className="break-words">{t.error || t.summary}</p>}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <PageHeader title="Central de comando" hint="O que a IA fez, o que precisa de você e o que mais importa agora">
        <div className="flex flex-wrap gap-2">
          {owner && <a className={ghostCls} href="#emergencia">Pausa de emergência</a>}
          <Link className={ghostCls} href="/assistente">Radar IA</Link>
          <Link className={ghostCls} href="/agentes">Agentes</Link>
          {manager && <Link className={ghostCls} href="/configuracoes/radar">Configurar o Radar</Link>}
        </div>
      </PageHeader>
      <Flash params={params} />
      {paused && <p role="status" className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">Automações interrompidas. Agentes e trabalhos automáticos esperam a liberação; ações manuais continuam.</p>}

      {emergency.channels.length > 0 && (
        <p role="alert" className="mb-4 rounded-md bg-red-50 p-3 text-sm font-medium text-red-900">
          Pausa de emergência ligada: nada sai nos canais bloqueados, nem o que for pedido à mão. Pausar campanha de anúncio continua possível.
        </p>
      )}

      {manager && (
        <div className="mb-4">
          <BriefingCard db={supabase} workspaceId={workspace.id} channels={settings.data?.channels} timeZone={workspace.timezone} />
        </div>
      )}

      <div className="mb-4">
        <CycleCard root={root} nodes={nodes} runs={(cycleRuns?.data ?? []) as CycleRun[]} paused={paused} manager={manager}
          owner={owner} dailyLimit={perDay} timeZone={workspace.timezone} />
      </div>

      {manager && <div className="mb-4"><WeekCard week={report?.content.week ?? null} /></div>}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Precisa de você">
          {manager ? (
            <>
              <p className="mb-2 text-sm">{approvals?.count ?? 0} aprovação(ões) pendente(s). <Link className="underline" href="/comando/aprovacoes">Gerir aprovações</Link></p>
              <ul className="mb-3 space-y-2">
                {pending.map((a) => <ApprovalItem key={a.id} a={a} view={describeApproval(a, lookups)} timeZone={workspace.timezone} canDecide={owner} />)}
              </ul>
            </>
          ) : <p className="mb-2 text-sm text-stone-600">Aprovações são visíveis à gestão.</p>}
          {list(waiting.data as Task[], "Nenhuma tarefa aguardando você.")}
          {(waiting.count ?? 0) > 8 && <Link className="text-sm underline" href="/agentes?status=waiting_human">Ver todas ({waiting.count})</Link>}
        </Card>

        <Card title="Maior impacto">
          {!manager ? <p className="text-sm text-stone-600">O plano do dia é visível à gestão. Veja a <Link className="underline" href="/hoje">Central comercial</Link>.</p> : (
            <>
              {!report ? <Empty>Nenhum plano gerado ainda.</Empty> : (
                <>
                  <p className="mb-2 text-sm text-stone-600">Plano de {date(report.period_start)}{report.period_start !== day && " (não é o de hoje)"}</p>
                  {!priorities.length ? <p className="text-sm">Nada urgente no momento do plano.</p> : (
                    <ol className="list-decimal space-y-1 pl-5 text-sm">
                      {priorities.map((p) => <li key={p.text}><Link className="underline" href={p.href}>{p.text}</Link>{p.you && <> <Badge tone="warn">precisa de você</Badge></>}</li>)}
                    </ol>
                  )}
                  {!!report.content.risks?.length && (
                    <>
                      <h3 className="mt-3 text-sm font-medium">Riscos</h3>
                      <ul className="list-disc pl-5 text-sm">{report.content.risks.map((r) => <li key={r}>{r}</li>)}</ul>
                    </>
                  )}
                  {report.content.budget && (
                    <p className="mt-2 text-sm">Mídia no mês: {report.content.budget.spentCents === null ? "gasto não informado" : brl(report.content.budget.spentCents)}
                      {" "}de {report.content.budget.limitCents ? brl(report.content.budget.limitCents) : "verba não informada"}.</p>
                  )}
                  {report.content.note && <p className="mt-2 text-sm"><Badge>Síntese da IA</Badge> {report.content.note}</p>}
                </>
              )}
              <form action={generatePlan} className="mt-3"><button className={buttonCls}>Gerar agora</button></form>
            </>
          )}
        </Card>

        <div id="tarefas">
          <Card title="Tarefas comerciais abertas">
            {!todo.data?.length ? <Empty>Nenhuma tarefa aberta.</Empty> : (
              <ul className="divide-y divide-stone-100">
                {todo.data.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <span>
                      {t.dedupe_key?.startsWith("feedback:") ? <Link className="underline" href={`/carteira/feedback/${t.dedupe_key.slice(9)}`}>{t.title}</Link>
                        : t.opportunity_id ? <Link className="underline" href={`/funil/${t.opportunity_id}`}>{t.title}</Link> : t.title}
                      <span className="block text-stone-600">{t.due_at ? `Prazo: ${date(t.due_at, workspace.timezone)}` : "Sem prazo"}</span>
                    </span>
                    <form action={completeTask}><input type="hidden" name="id" value={t.id} /><button className={ghostCls}>Concluir</button></form>
                  </li>
                ))}
              </ul>
            )}
            {(todo.count ?? 0) > 10 && <p className="text-sm text-stone-600">Mostrando 10 de {todo.count}, por prazo.</p>}
          </Card>
        </div>

        <Card title="O que a IA executou">{list(executed.data as Task[], "Nenhuma execução concluída ainda.")}</Card>

        <Card title="Falhas e alertas">
          {(sources.count ?? 0) > 0 && <p className="mb-2 text-sm">{sources.count} fonte(s) com falha de coleta. <Link className="underline" href="/sinais">Ver sinais</Link></p>}
          {list(failed.data as Task[], "Nenhuma tarefa com falha.")}
          {(failed.count ?? 0) > 8 && <Link className="text-sm underline" href="/agentes?status=failed">Ver todas ({failed.count})</Link>}
        </Card>

        <Card title="Consumo de IA no mês">
          {!owner ? <p className="text-sm text-stone-600">Consumo e custo são visíveis apenas ao proprietário.</p> : (
            <div className="space-y-1 text-sm">
              <p><span className="font-medium">Tokens (usados ou reservados): </span>{tokens.toLocaleString("pt-BR")}</p>
              <p><span className="font-medium">Custo estimado: </span>{usd(cost)}</p>
              <p><span className="font-medium">Limite da operação: </span>{settings.data?.ai_monthly_token_limit?.toLocaleString("pt-BR") ?? "não informado (vale o do servidor)"}</p>
              {unpriced > 0 && <p className="text-stone-600">{unpriced} chamada(s) sem preço conhecido não entram no custo.</p>}
              <p className="text-stone-600">Estimativa pelo preço de lista, em dólar. A fatura do provedor é a referência.</p>
            </div>
          )}
        </Card>

        {owner && <EmergencyCard state={emergency} held={held} campaigns={campaigns} timeZone={workspace.timezone} />}

        <Card title="Controle das automações">
          {manager ? (
            <form action={setPause}>
              <input type="hidden" name="paused" value={paused ? "0" : "1"} />
              <button className={paused ? buttonCls : "rounded-md bg-red-800 px-4 py-2 text-sm font-medium text-white hover:bg-red-900"}>
                {paused ? "Liberar as automações" : "Interromper todas as automações"}
              </button>
            </form>
          ) : <p className="text-sm">{paused ? "Automações interrompidas." : "Automações liberadas."} Só a gestão altera.</p>}
          <p className="mt-2 text-sm text-stone-600">{PAUSE_NOTE}</p>
          {owner && (
            <form action={revokeAll} className="mt-4 space-y-2 border-t border-stone-100 pt-3">
              <label className="flex gap-2 text-sm"><input type="checkbox" name="confirm" required />Revogar todas as autorizações pendentes e aprovadas ainda não usadas</label>
              <button className={ghostCls}>Revogar autorizações</button>
            </form>
          )}
        </Card>
      </div>
    </>
  );
}
