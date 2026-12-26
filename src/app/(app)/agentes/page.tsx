import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { HANDLERS } from "@/modules/agents/handlers";
import { AGENTS, agentDef } from "@/modules/agents/registry";
import { PAGE_SIZE, pageNumber, searchTerm } from "@/modules/crm/util";
import { runNow, saveConfig } from "./actions";
import { AUTONOMY, PAUSE_NOTE, TASK_STATUS, TASK_TONE, TIER, type TaskStatus } from "./labels";

type Config = {
  agent: string; enabled: boolean; autonomy: keyof typeof AUTONOMY; disabled_tools: string[]; model_tier: keyof typeof TIER;
  schedule_hours: number | null; max_runs_per_day: number; max_tokens_per_run: number; timeout_seconds: number; max_concurrency: number;
};
type Task = { id: string; agent: string; title: string; status: TaskStatus; summary: string | null; created_at: string };
type Params = { status?: string; agente?: string; q?: string; p?: string; ok?: string; erro?: string };

const NUMBERS = [
  ["max_runs_per_day", "Execuções por dia", 20, 0, 500], ["max_tokens_per_run", "Tokens por execução", 30000, 0, 500000],
  ["timeout_seconds", "Tempo limite (segundos)", 120, 10, 240], ["max_concurrency", "Execuções simultâneas", 1, 1, 5],
] as const;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const status = (Object.keys(TASK_STATUS) as TaskStatus[]).find((s) => s === params.status);
  const agent = AGENTS.find((a) => a.key === params.agente)?.key;
  const q = searchTerm(params.q);
  const page = pageNumber(params.p);

  let queue = supabase.from("agent_tasks").select("id,agent,title,status,summary,created_at").eq("workspace_id", workspace.id);
  if (status) queue = queue.eq("status", status);
  if (agent) queue = queue.eq("agent", agent);
  if (q) queue = queue.ilike("title", `%${q}%`);
  const [configs, open, tasks, settings] = await Promise.all([
    supabase.from("agent_configs")
      .select("agent,enabled,autonomy,disabled_tools,model_tier,schedule_hours,max_runs_per_day,max_tokens_per_run,timeout_seconds,max_concurrency")
      .eq("workspace_id", workspace.id),
    supabase.from("agent_tasks").select("agent,status").eq("workspace_id", workspace.id)
      .in("status", ["queued", "running", "waiting_human", "waiting_approval"]).limit(1000),
    queue.order("created_at", { ascending: false }).order("id").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    supabase.from("radar_settings").select("automations_paused").eq("workspace_id", workspace.id).maybeSingle(),
  ]);
  const error = configs.error ?? open.error ?? tasks.error ?? settings.error;
  if (error) throw new Error(error.message);
  const rows = tasks.data as Task[];
  const byAgent = new Map((configs.data as Config[]).map((c) => [c.agent, c]));
  const count = (key: string, s: TaskStatus) => open.data!.filter((t) => t.agent === key && t.status === s).length;
  const filters = new URLSearchParams(Object.entries({ status, agente: agent, q: params.q?.slice(0, 80) })
    .filter((e): e is [string, string] => Boolean(e[1]))).toString();

  return (
    <>
      <PageHeader title="Agentes de IA" hint="Agentes começam desligados. Sem chave de IA, os executores usam regras.">
        <Link className={ghostCls} href="/comando">Central de comando</Link>
      </PageHeader>
      <Flash params={params} />
      {settings.data?.automations_paused && <p role="status" className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">Automações interrompidas. {PAUSE_NOTE}</p>}

      <ul className="grid gap-3 lg:grid-cols-2">
        {AGENTS.map((a) => {
          const c = byAgent.get(a.key);
          const runners = HANDLERS.filter((h) => h.agent === a.key && h.standalone);
          return (
            <li key={a.key}>
              <Card>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-medium">{a.label}</h2>
                  <Badge tone={c?.enabled ? "good" : "neutral"}>{c?.enabled ? "Habilitado" : "Desligado"}</Badge>
                  {count(a.key, "running") > 0 && <Badge tone="warn">Executando</Badge>}
                </div>
                <p className="text-sm text-stone-600">{a.objective}</p>
                <p className="mt-1 text-sm">
                  {count(a.key, "queued")} na fila · {count(a.key, "waiting_human") + count(a.key, "waiting_approval")} aguardando ·{" "}
                  <Link className="underline" href={`/agentes?agente=${a.key}#fila`}>ver tarefas</Link>
                </p>
                <p className="mt-1 text-sm text-stone-600">
                  Ferramentas: {a.tools.map((t) => t.label + (c?.disabled_tools.includes(t.name) ? " (desligada)" : "")).join(", ")}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {runners.map((h) => (
                    <form key={h.kind} action={runNow}>
                      <input type="hidden" name="agent" value={a.key} />
                      <input type="hidden" name="kind" value={h.kind} />
                      <button className={ghostCls}>Executar agora: {h.title}</button>
                    </form>
                  ))}
                  {!runners.length && <p className="text-sm text-stone-600">Sem executor para rodar sozinho.</p>}
                </div>
                {role === "owner" && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-sm underline">Configurar</summary>
                    <form action={saveConfig} className="mt-3 space-y-3">
                      <input type="hidden" name="agent" value={a.key} />
                      <label className="flex gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={c?.enabled ?? false} />Habilitado</label>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Autonomia">
                          <select className={inputCls} name="autonomy" defaultValue={c?.autonomy ?? "suggest"}>
                            {Object.entries(AUTONOMY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                          </select>
                        </Field>
                        <Field label="Nível de modelo">
                          <select className={inputCls} name="model_tier" defaultValue={c?.model_tier ?? a.tier}>
                            {Object.entries(TIER).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                          </select>
                        </Field>
                        {runners.length > 0 && (
                          <Field label="Repetir a cada (horas, vazio = sem agenda)">
                            <input className={inputCls} type="number" name="schedule_hours" min={1} max={720} defaultValue={c?.schedule_hours ?? ""} />
                          </Field>
                        )}
                        {NUMBERS.map(([name, label, fallback, min, max]) => (
                          <Field key={name} label={label}>
                            <input className={inputCls} type="number" name={name} required min={min} max={max} defaultValue={c?.[name] ?? fallback} />
                          </Field>
                        ))}
                      </div>
                      <fieldset className="text-sm">
                        <legend className="mb-1 text-stone-700">Desligar ferramentas</legend>
                        {a.tools.map((t) => (
                          <label key={t.name} className="flex gap-2">
                            <input type="checkbox" name="disabled_tools" value={t.name} defaultChecked={c?.disabled_tools.includes(t.name) ?? false} />
                            {t.label}{t.effect === "external" && " (ação externa: exige execução e aprovação)"}
                          </label>
                        ))}
                      </fieldset>
                      <button className={buttonCls}>Salvar</button>
                    </form>
                  </details>
                )}
              </Card>
            </li>
          );
        })}
      </ul>

      <h2 id="fila" className="mb-3 mt-8 text-lg font-semibold">Fila compartilhada</h2>
      <form method="get" action="/agentes#fila" className="mb-3 flex flex-wrap gap-2">
        <div className="w-full sm:w-56"><input className={inputCls} name="q" defaultValue={params.q} placeholder="Buscar pelo título" aria-label="Buscar tarefa pelo título" /></div>
        <div className="w-full sm:w-52">
          <select className={inputCls} name="status" defaultValue={status ?? ""} aria-label="Situação">
            <option value="">Todas as situações</option>
            {Object.entries(TASK_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div className="w-full sm:w-52">
          <select className={inputCls} name="agente" defaultValue={agent ?? ""} aria-label="Agente">
            <option value="">Todos os agentes</option>
            {AGENTS.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
          </select>
        </div>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!rows.length ? <Empty>Nenhuma tarefa com esses filtros.</Empty> : (
        <Table head={["Tarefa", "Agente", "Situação", "Criada em"]}>
          {rows.slice(0, PAGE_SIZE).map((t) => (
            <tr key={t.id}>
              <td><Link className="underline" href={`/agentes/${t.id}`}>{t.title}</Link>{t.summary && <p className="text-stone-600">{t.summary}</p>}</td>
              <td>{agentDef(t.agent)?.label ?? t.agent}</td>
              <td><Badge tone={TASK_TONE[t.status]}>{TASK_STATUS[t.status]}</Badge></td>
              <td>{date(t.created_at, workspace.timezone)}</td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={rows.length > PAGE_SIZE} base={`/agentes${filters ? `?${filters}` : ""}`} />
    </>
  );
}
