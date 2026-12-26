import type { SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { MemoryContext } from "@/components/memory-context";
import { Badge, buttonCls, Card, Empty, Field, ghostCls, inputCls } from "@/components/ui";
import { brl, date, today } from "@/lib/format";
import { memoryForOpportunities } from "@/modules/companies/memory-context";
import { loadBriefing } from "@/modules/director/briefing";
import { parseBriefing } from "@/modules/director/config";
import { canApprove, outcomes, STATUS_LABEL, type Action } from "@/modules/director/decisions";
import type { Reason } from "@/modules/director/score";
import { missingTable } from "@/modules/reports/sales";
import { decidePlanItem, generateNow, reviewNow, saveBriefingConfig } from "./briefing-actions";

type Item = { key: string; skill_task_id: string | null; id: string; day: string; title: string; href: string; score: number; reasons: Reason[]; next_action: string; dependency: string | null;
  status: string; note: string | null; opportunity_id: string | null; agent_task_id: string | null; crm_task_id: string | null };
const WEEKDAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const ACTIONS: [Action, string, string[]][] = [
  ["approve", "Aprovar", ["suggested", "returned"]],
  ["take_over", "Assumir", ["suggested", "approved", "returned"]],
  ["pause", "Pausar", ["suggested", "approved", "returned"]],
  ["resume", "Retomar", ["paused"]],
  ["return", "Devolver", ["suggested", "approved", "taken_over"]],
  ["reject", "Rejeitar", ["suggested", "approved", "returned", "paused"]],
];

/** Só para a gestão: lê o que foi gravado; nada é recalculado a cada visita. */
export async function BriefingCard({ db, workspaceId, channels, timeZone }:
  { db: SupabaseClient; workspaceId: string; channels: unknown; timeZone: string }) {
  const cfg = parseBriefing(channels, timeZone);
  const [briefing, weekly] = await Promise.all([loadBriefing(db, workspaceId), loadBriefing(db, workspaceId, "weekly")]);
  let items: Item[] = [];
  if (briefing) {
    const r = await db.from("director_items")
      .select("id,key,skill_task_id,day,title,href,score,reasons,next_action,dependency,status,note,opportunity_id,agent_task_id,crm_task_id")
      .eq("workspace_id", workspaceId).eq("day", briefing.period_start).order("score", { ascending: false }).limit(100);
    if (r.error && !missingTable(r.error)) throw new Error(r.error.message);
    items = (r.data ?? []) as Item[];
  }
  const real = await outcomes(db, workspaceId, items);
  // Lida na hora, fora do plano gravado; só as primeiras empresas, na ordem de prioridade.
  const memory = await memoryForOpportunities(db, workspaceId, items.flatMap((i) => i.opportunity_id ?? []), "director", today(timeZone));
  const c = briefing?.content;
  const review = weekly?.content.review;

  return (
    <Card title="Briefing do diretor">
      <div id="briefing" className="space-y-3 text-sm">
        {!c ? <Empty>Nenhum briefing gravado. Gere agora; se não aparecer, aplique a migração 0032.</Empty> : (
          <>
            <p className="text-stone-600">
              Briefing de {date(c.day)}, atualizado em {date(c.generatedAt, c.timezone)}{c.day !== today(c.timezone) && " (não é o de hoje)"}
            </p>
            {c.goal && (
              <p>
                <span className="font-medium">Meta:</span> {brl(c.goal.closedCents)} de {brl(c.goal.targetCents)} em {c.goal.orders} pedido(s).
                Falta {brl(c.goal.gapCents)}; {c.goal.remainingDays} dia(s) útil(eis) restante(s).
                Propostas abertas: {c.goal.openProposals.count} ({brl(c.goal.openProposals.cents)}).{" "}
                {c.goal.atRisk && <Badge tone="warn">abaixo do esperado</Badge>} <Link className="underline" href="/resultados">Ver meta</Link>
              </p>
            )}
            {!!c.risks.length && <ul className="list-disc pl-5">{c.risks.map((r) => <li key={r.text}><Link className="underline" href={r.href}>{r.text}</Link></li>)}</ul>}
            {!items.length ? <p>Nada urgente no plano.</p> : (
              <ol className="divide-y divide-stone-100">
                {items.map((i) => (
                  <li key={i.id} className="py-2">
                    <Link className="font-medium underline" href={i.href}>{i.title}</Link>{" "}
                    <Badge>{STATUS_LABEL[i.status] ?? i.status}</Badge> {real.has(i.id) && <Badge tone="good">{real.get(i.id)}</Badge>}
                    <p>Próxima ação: {i.next_action}</p>
                    {i.dependency && <p className="text-amber-900">{i.dependency}</p>}
                    <details>
                      <summary className="cursor-pointer text-stone-600">{i.score} pontos: por quê e decidir</summary>
                      <ul className="list-disc pl-5">{i.reasons.map((r) => <li key={r.reason}>+{r.points} {r.factor}: {r.reason}</li>)}</ul>
                      {i.note && <p>Observação: {i.note}</p>}
                      <MemoryContext memory={memory.get(i.opportunity_id ?? "")} />
                      {i.skill_task_id && <p><Link className="underline" href={`/agentes/${i.skill_task_id}`}>Ver a sugestão da Skill</Link></p>}
                      <form action={decidePlanItem} className="mt-2 flex flex-wrap gap-2">
                        <input type="hidden" name="id" value={i.id} />
                        <input className={inputCls} name="note" maxLength={500} placeholder="Motivo (para devolver ou rejeitar)" aria-label="Motivo" />
                        {ACTIONS.filter(([action, , from]) => from.includes(i.status) && (action !== "approve" || canApprove(i.key))).map(([action, label]) =>
                          <button key={action} className={ghostCls} name="action" value={action}>{label}</button>)}
                      </form>
                    </details>
                  </li>
                ))}
              </ol>
            )}
            {c.omitted > 0 && <p className="text-stone-600">{c.omitted} ação(ões) ficaram fora pela capacidade diária.</p>}
            <details>
              <summary className="cursor-pointer text-stone-600">Frescor dos dados e limitações</summary>
              <ul className="list-disc pl-5">
                {c.freshness.map((f) => <li key={f.source}>{f.source}: {f.status}{f.asOf ? ` (dados de ${date(f.asOf, c.timezone)})` : ""}{f.note ? `, ${f.note}` : ""}</li>)}
                {c.limitations.map((l) => <li key={l}>{l}</li>)}
              </ul>
            </details>
          </>
        )}
        {review && (
          <details>
            <summary className="cursor-pointer font-medium">Revisão da semana de {date(review.from)} a {date(review.to)}</summary>
            <p>
              Ritmo necessário para a meta: {review.requiredCents === null ? "sem briefing registrado na semana" : `${brl(review.requiredCents)} desde ${date(review.requiredFrom!)}`}.
              Realizado no mesmo período: {brl(review.actualCents)} em {review.orders} pedido(s).
              {review.monthForecastCents !== null && ` Previsão base do mês naquele dia: ${brl(review.monthForecastCents)}.`}
            </p>
            <p>Plano: {review.items.planned} ação(ões), {review.items.approved} aprovada(s) ou assumida(s), {review.items.rejected} rejeitada(s), {review.items.done} com efeito confirmado, {review.items.won} com pedido.</p>
            {!!review.byOrigin.length && <ul className="list-disc pl-5">{review.byOrigin.map((o) => <li key={o.label}>{o.label}: {brl(o.cents)} ({o.orders})</li>)}</ul>}
            {!!review.bottlenecks.length && <p>Gargalos: {review.bottlenecks.join(", ")}.</p>}
          </details>
        )}
        <div className="flex flex-wrap gap-2">
          <form action={generateNow}><button className={buttonCls}>Gerar briefing agora</button></form>
          <form action={reviewNow}><button className={ghostCls}>Revisar semana passada</button></form>
        </div>
        <details>
          <summary className="cursor-pointer text-stone-600">Agenda: {cfg.enabled ? `${cfg.time} (${cfg.timezone}), ${cfg.days.map((d) => WEEKDAYS[d]).join(", ")}` : "desligada"}</summary>
          <form action={saveBriefingConfig} className="mt-2 space-y-2">
            <label className="flex gap-2"><input type="checkbox" name="enabled" defaultChecked={cfg.enabled} />Gerar automaticamente (exige o agente Diretor ligado)</label>
            <Field label="Horário"><input className={inputCls} type="time" name="time" defaultValue={cfg.time} required /></Field>
            <Field label="Fuso"><input className={inputCls} name="timezone" defaultValue={cfg.timezone} /></Field>
            <fieldset className="flex flex-wrap gap-3">
              <legend className="font-medium">Dias (feriados ficam de fora)</legend>
              {WEEKDAYS.map((label, d) => <label key={label} className="flex gap-1"><input type="checkbox" name="days" value={d} defaultChecked={cfg.days.includes(d)} />{label}</label>)}
            </fieldset>
            <button className={ghostCls}>Salvar agenda</button>
          </form>
        </details>
      </div>
    </Card>
  );
}
