import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { APPROVAL_KIND } from "@/modules/processes/agent";
import { AUTONOMY, delegability, EVENTS, EVERY, OPERATORS, RUN_STATUS, STEP_TYPE, suggestions, TRIGGER_TYPE, WEEKDAYS } from "@/modules/processes/contract";
import { COMPUTED } from "@/modules/processes/inputs";
import { DELEGATION, RISK, TEXTS } from "@/modules/processes/form";
import { actionOptions, getProcess, listRuns, processMetrics } from "@/modules/processes/service";
import { baselineKinds } from "@/modules/processes/returns";
import { listSkills } from "@/modules/skills/service";
import { baseline, cancel, confirm, decide, publish, retry, save, start, state } from "../actions";

const STEP_STATUS: Record<string, string> = {
  queued: "Na fila", running: "Executando", waiting_approval: "Aguardando aprovação", waiting_human: "Aguardando pessoa",
  done: "Concluída", failed: "Falhou", cancelled: "Cancelada", rejected: "Reprovada",
};
const options = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => <option key={k} value={k}>{v}</option>);
const when = (d: string, timeZone: string) => new Date(d).toLocaleString("pt-BR", { timeZone });
const brl = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const [{ id }, flash] = await Promise.all([params, searchParams]);
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const found = await getProcess(supabase, workspace.id, id).catch(() => null);
  if (!found) notFound();
  const { process, versions, live, latest } = found;
  const manage = role === "owner" || role === "commercial_manager", owner = role === "owner";
  const spec = latest.content;
  const kind = (await baselineKinds(supabase, workspace.id)).get(id) ?? "estimated";
  const [runs, m, skills] = await Promise.all([
    listRuns(supabase, workspace.id, id, 10),
    // Registro de execução e pedidos de aprovação não são legíveis por todos os papéis: o servidor resume.
    processMetrics(adminClient(), workspace.id, process),
    listSkills(supabase, workspace.id),
  ]);
  const waiting = runs.flatMap((r) => r.steps.filter((s) => s.status === "waiting_approval").map((s) => s.id));
  const pending = owner && waiting.length ? (await supabase.from("approvals").select("subject,content_hash,content").eq("workspace_id", workspace.id)
    .eq("action_kind", APPROVAL_KIND).eq("status", "pending").in("subject", waiting)).data ?? [] : [];
  const max = delegability(spec.delegation, spec.risk);
  const hidden = <input type="hidden" name="process" value={id} />;
  const rows = [...spec.steps, null, null];
  const published = skills.filter((s) => s.live?.status === "published" && !s.suspended_at);

  return (
    <>
      <PageHeader title={spec.name} hint={spec.objective}><Link className={ghostCls} href="/processos">Voltar</Link></PageHeader>
      <Flash params={flash} />
      <div className="space-y-4">
        <Card title="Situação">
          <p className="mb-3 text-sm">
            <Badge tone={process.state === "active" ? "good" : process.state === "paused" ? "warn" : "neutral"}>
              {{ active: "Ligado", paused: "Pausado", off: "Desligado" }[process.state]}</Badge>{" "}
            {live ? `Vigente: v${live.number} (${AUTONOMY[live.content.autonomy]}, ${TRIGGER_TYPE[live.content.trigger.type].toLowerCase()})` : "Sem versão publicada"}
            {latest.status === "draft" && ` · rascunho v${latest.number}`}
          </p>
          <p className="mb-3 text-sm text-stone-600">Delegação: até {AUTONOMY[max.max].toLowerCase()}. {max.reason}</p>
          {manage && (
            <div className="flex flex-wrap gap-2">
              {[{ dry: "1", label: "Executar teste" }, ...(process.state === "active" ? [{ dry: "0", label: "Executar agora" }] : [])].map((b) => (
                <form key={b.dry} action={start}>{hidden}<input type="hidden" name="dry" value={b.dry} />
                  <input type="hidden" name="nonce" value={randomUUID()} /><button className={ghostCls}>{b.label}</button></form>
              ))}
              {owner && latest.status === "draft" && (
                <form action={publish}>{hidden}<input type="hidden" name="version" value={latest.id} /><button className={buttonCls}>Aprovar e publicar v{latest.number}</button></form>
              )}
              {owner && live && process.state !== "active" && (
                <form action={state}>{hidden}<input type="hidden" name="state" value="active" /><button className={buttonCls}>{process.state === "paused" ? "Retomar" : "Ligar"}</button></form>
              )}
              {process.state === "active" && <form action={state}>{hidden}<input type="hidden" name="state" value="paused" /><button className={ghostCls}>Pausar</button></form>}
              {process.state !== "off" && <form action={state}>{hidden}<input type="hidden" name="state" value="off" /><button className={ghostCls}>Desligar</button></form>}
            </div>
          )}
        </Card>

        <Card title="Histórico de execuções">
          {!runs.length ? <Empty>Nenhuma execução.</Empty> : runs.map((r) => (
            <details key={r.id} open={r === runs[0]} className="mb-3 border-b border-stone-100 pb-2 text-sm">
              <summary className="cursor-pointer">
                {when(r.created_at, workspace.timezone)} · v{versions.find((v) => v.id === r.version_id)?.number} · {r.dry_run ? "teste" : TRIGGER_TYPE[r.trigger as keyof typeof TRIGGER_TYPE].toLowerCase()} · <strong>{RUN_STATUS[r.status]}</strong>
              </summary>
              {r.error && <p className="text-red-800">{r.error}</p>}
              <ul className="mt-2 space-y-2">
                {r.steps.map((s) => {
                  const ask = pending.find((p) => p.subject === s.id);
                  return (
                    <li key={s.id}>
                      <span className="font-medium">{s.title.replace(`${spec.name}: `, "")}</span> · {STEP_STATUS[s.status]}
                      {s.output?.skipped ? " (pulada)" : ""}{s.overdue && <Badge tone="bad">prazo vencido</Badge>}
                      {s.depends_on.length > 0 && <span className="text-xs text-stone-600"> · depende de {s.depends_on.length}</span>}
                      <p className="text-stone-600">{s.summary ?? s.error}</p>
                      {ask && (
                        <div className="my-1 rounded-md bg-stone-50 p-2 text-xs">
                          <p className="font-medium">O que está sendo aprovado (resultado das etapas anteriores):</p>
                          <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{JSON.stringify((ask.content as { before?: unknown[] }).before ?? [], null, 1)}</pre>
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {ask && ["1", "0"].map((v) => (
                          <form key={v} action={decide}>{hidden}<input type="hidden" name="task" value={s.id} /><input type="hidden" name="hash" value={ask.content_hash} />
                            <input type="hidden" name="approve" value={v} /><button className={v === "1" ? buttonCls : ghostCls}>{v === "1" ? "Aprovar" : "Reprovar"}</button></form>
                        ))}
                        {s.kind === "process.human" && s.status === "waiting_human" && !s.output?.paused && (
                          <form action={confirm}>{hidden}<input type="hidden" name="task" value={s.id} /><button className={ghostCls}>Marcar como concluída</button></form>
                        )}
                        {manage && s.status === "failed" && (
                          <form action={retry}>{hidden}<input type="hidden" name="task" value={s.id} /><button className={ghostCls}>Tentar de novo</button></form>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {manage && ["running", "waiting", "failed"].includes(r.status) && (
                <form action={cancel} className="mt-2">{hidden}<input type="hidden" name="run" value={r.id} /><button className={ghostCls}>Cancelar execução</button></form>
              )}
            </details>
          ))}
        </Card>

        <Card title="Indicadores (últimas 100 execuções reais)">
          <p className="text-sm">
            {m.runs} execução(ões), {m.done} concluída(s), {m.failed} com falha, {m.reworked} com nova tentativa, {m.interventions} intervenção(ões) de pessoa.
            {m.averageSeconds !== null && ` Tempo médio de automação: ${Math.round(m.averageSeconds)} s.`}
            {m.aiCostMicros > 0 && ` Custo de IA registrado: US$ ${(m.aiCostMicros / 1_000_000).toFixed(4)}.`}
            {" "}Custo de IA por execução concluída: {m.costPerRunMicros === null ? "não informado"
              : `US$ ${(m.costPerRunMicros / 1_000_000).toFixed(4)} (média de ${m.costKnownRuns} com custo conhecido)`}.
          </p>
          <p className="mt-2 text-sm">
            {m.savedMinutes === null ? "Tempo poupado: sem referência informada ou sem execução concluída."
              : `Tempo poupado (referência ${kind === "measured" ? "medida" : "estimada"}): ${Math.round(m.savedMinutes)} min${m.avoidedCents !== null ? ` (custo evitado estimado ${brl(m.avoidedCents)})` : ""}.`}
          </p>
          {process.baseline_source && (
            <p className="text-xs text-stone-600">
              Premissas: {Number(process.manual_minutes)} min por execução manual, {Number(process.intervention_minutes)} min por intervenção
              {process.hourly_cost_cents !== null && `, ${brl(Number(process.hourly_cost_cents))} por hora`}. Origem: {process.baseline_source}. Referência {kind === "measured" ? "medida" : "estimada"}; é produtividade, não faturamento.
            </p>
          )}
          <ul className="mt-2 list-disc pl-5 text-sm">{suggestions(m, Boolean(process.baseline_source)).map((s) => <li key={s}>{s}</li>)}</ul>
          {manage && (
            <form action={baseline} className="mt-3 grid gap-3 sm:grid-cols-4 sm:items-end">
              {hidden}
              <Field label="Minutos à mão, por execução"><input className={inputCls} name="manual" inputMode="decimal" defaultValue={process.manual_minutes ?? ""} required /></Field>
              <Field label="Minutos por intervenção"><input className={inputCls} name="intervention" inputMode="decimal" defaultValue={process.intervention_minutes ?? ""} required /></Field>
              <Field label="Custo da hora (R$)"><input className={inputCls} name="hourly" inputMode="decimal" defaultValue={process.hourly_cost_cents === null ? "" : Number(process.hourly_cost_cents) / 100} /></Field>
              <Field label="Origem da referência"><select className={inputCls} name="kind" defaultValue={kind}>
                <option value="estimated">Estimada</option><option value="measured">Medida (cronometrada)</option></select></Field>
              <Field label="Como foi medido"><input className={inputCls} name="source" defaultValue={process.baseline_source ?? ""} required /></Field>
              <button className={ghostCls}>Salvar referência</button>
            </form>
          )}
        </Card>

        {manage && (
          <Card title="Configuração e etapas">
            <form action={save} className="space-y-4">
              {hidden}<input type="hidden" name="rows" value={rows.length} />
              <div className="grid gap-3 sm:grid-cols-2">
                {Object.entries(TEXTS).map(([k, label]) => (
                  <Field key={k} label={label}><input className={inputCls} name={k} defaultValue={spec[k as keyof typeof TEXTS]} /></Field>
                ))}
                <Field label="Risco"><select className={inputCls} name="risk" defaultValue={spec.risk}>{options(RISK)}</select></Field>
                <Field label="Autonomia"><select className={inputCls} name="autonomy" defaultValue={spec.autonomy}>{options(AUTONOMY)}</select></Field>
                <Field label="Gatilho"><select className={inputCls} name="trigger" defaultValue={spec.trigger.type}>{options(TRIGGER_TYPE)}</select></Field>
                <Field label="Agenda: repetição"><select className={inputCls} name="every" defaultValue={spec.trigger.every ?? ""}><option value="">Por intervalo de horas</option>{options(EVERY)}</select></Field>
                <Field label="Agenda: hora (fuso da operação)"><input className={inputCls} type="time" name="time" defaultValue={spec.trigger.time ?? ""} /></Field>
                <Field label="Agenda semanal: dia"><select className={inputCls} name="weekday" defaultValue={spec.trigger.weekday ?? ""}><option value="">Nenhum</option>{WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></Field>
                <Field label="Agenda: a cada quantas horas"><input className={inputCls} type="number" min={1} max={720} name="everyHours" defaultValue={spec.trigger.everyHours ?? ""} /></Field>
                <Field label="Evento"><select className={inputCls} name="event" defaultValue={spec.trigger.event ?? ""}><option value="">Nenhum</option>{options(EVENTS)}</select></Field>
                <Field label="Execuções abertas ao mesmo tempo"><input className={inputCls} type="number" min={1} max={5} name="maxOpenRuns" defaultValue={spec.maxOpenRuns} /></Field>
              </div>
              <fieldset className="text-sm"><legend className="mb-1 font-medium">Delegabilidade</legend>
                {Object.entries(DELEGATION).map(([k, label]) => (
                  <label key={k} className="mr-4 inline-flex items-center gap-1"><input type="checkbox" className="size-6" name={k} defaultChecked={spec.delegation[k as keyof typeof DELEGATION]} />{label}</label>
                ))}
              </fieldset>
              <p className="text-sm text-stone-600">Etapas: deixe o identificador em branco para remover. Etapas sem dependência entre si rodam em paralelo.</p>
              <p className="text-sm text-stone-600">Na entrada da Skill, o Radar preenche na hora de rodar: {Object.entries(COMPUTED).map(([k, v]) => `{{${k}}} = ${v}`).join("; ")}.</p>
              {rows.map((s, i) => (
                <fieldset key={s?.key ?? `nova-${i}`} className="grid gap-2 rounded-md border border-stone-200 p-3 sm:grid-cols-3">
                  <legend className="text-sm font-medium">{s ? `Etapa ${i + 1}` : "Nova etapa"}</legend>
                  <Field label="Identificador"><input className={inputCls} name={`key${i}`} defaultValue={s?.key} /></Field>
                  <Field label="Título"><input className={inputCls} name={`title${i}`} defaultValue={s?.title} /></Field>
                  <Field label="Tipo"><select className={inputCls} name={`type${i}`} defaultValue={s?.type ?? "human"}>{options(STEP_TYPE)}</select></Field>
                  <Field label="Ação do agente"><select className={inputCls} name={`action${i}`} defaultValue={s?.type === "agent" ? s.action : ""}>
                    <option value="">Nenhuma</option>{actionOptions().map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</select></Field>
                  <Field label="Skill publicada"><select className={inputCls} name={`skill${i}`} defaultValue={s?.type === "skill" ? s.action : ""}>
                    <option value="">Nenhuma</option>{published.map((k) => <option key={k.slug} value={k.slug}>{k.live!.content.name}</option>)}</select></Field>
                  <Field label="Entrada da Skill (campo: valor)"><textarea className={inputCls} name={`input${i}`} rows={2} defaultValue={Object.entries(s?.input ?? {}).map(([k, v]) => `${k}: ${v}`).join("\n")} /></Field>
                  <Field label="Depende de (identificadores, por vírgula)"><input className={inputCls} name={`deps${i}`} defaultValue={s?.dependsOn.join(", ")} /></Field>
                  <Field label="Prazo (horas)"><input className={inputCls} type="number" min={1} max={720} name={`deadline${i}`} defaultValue={s?.deadlineHours ?? ""} /></Field>
                  <label className="flex items-center gap-1 text-sm"><input type="checkbox" className="size-6" name={`optional${i}`} defaultChecked={s?.optional} />Falha não derruba a execução</label>
                  <Field label="Condição: etapa de origem"><input className={inputCls} name={`from${i}`} defaultValue={s?.when?.from} /></Field>
                  <Field label="Condição: campo do resultado"><input className={inputCls} name={`field${i}`} defaultValue={s?.when?.field} /></Field>
                  <Field label="Condição: regra"><select className={inputCls} name={`op${i}`} defaultValue={s?.when?.op ?? "gt0"}>{options(OPERATORS)}</select></Field>
                </fieldset>
              ))}
              <button className={buttonCls}>Salvar rascunho</button>
            </form>
          </Card>
        )}

        <Card title="Versões">
          <ul className="text-sm">{versions.map((v) => (
            <li key={v.id}>v{v.number} · {{ draft: "rascunho", published: "vigente", superseded: "substituída" }[v.status]}{v.published_at && ` · publicada em ${when(v.published_at, workspace.timezone)}`}</li>
          ))}</ul>
        </Card>
      </div>
    </>
  );
}
