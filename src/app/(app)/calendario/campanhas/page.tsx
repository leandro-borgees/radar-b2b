import Link from "next/link";
import { Badge, buttonCls, Empty, Flash, ghostCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { CHANNEL_NAME } from "@/modules/cadence/eligibility";
import { audience, loadPlans, missingTable, planResult, playbookState, UNAVAILABLE } from "@/modules/seasonal/service";
import { approve, cancel, landing, step } from "./actions";

const STATUS = { planned: "Aguardando aprovação", approved: "Aprovada", on_hold: "Suspensa", cancelled: "Cancelada" } as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ plano?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const manager = role === "owner" || role === "commercial_manager";
  const day = today(workspace.timezone);
  let plans: Awaited<ReturnType<typeof loadPlans>>;
  try { plans = await loadPlans(supabase, workspace.id); }
  catch (e) {
    if (!missingTable(e as { code?: string; message: string })) throw e;
    return (<><PageHeader title="Campanhas sazonais" /><Empty>{UNAVAILABLE}</Empty></>);
  }
  const process = await playbookState(supabase, workspace.id);
  const open = plans.find((p) => p.id === params.plano);
  const people = open && open.status !== "cancelled" ? await audience(supabase, workspace.id, open.id, workspace.timezone) : null;
  const result = open ? await planResult(supabase, workspace.id, open) : null;
  const previous = open ? plans.find((p) => p.event_name === open.event_name && p.edition === open.edition - 1) : undefined;
  const before = previous ? await planResult(supabase, workspace.id, previous) : null;

  // Pedidos e receita dependem dos lançamentos financeiros, que o RLS só mostra à gestão.
  return (
    <>
      <PageHeader title="Campanhas sazonais" hint="Cada data planejada no calendário, com passos e prazos. Nada é enviado por aqui." />
      <Flash params={params} />
      <p className="mb-4 text-sm"><Link className="underline" href="/calendario">Voltar ao calendário</Link></p>
      {process !== "active" && <p className="mb-4 text-sm text-amber-800">
        {process === "missing" ? "O processo \"Campanha sazonal\" não está instalado." : "O processo \"Campanha sazonal\" não está ligado."} As campanhas andam só pelas datas daqui. <Link className="underline" href="/processos">Abrir processos</Link>
      </p>}
      {!plans.length && <Empty>Nenhuma campanha. Em Calendário, escolha uma data com dia informado e use &quot;Planejar campanha&quot;.</Empty>}
      <ul className="space-y-3">
        {plans.map((p) => {
          const late = p.steps.filter((s) => !s.done_at && s.due_on < day).length;
          return (
            <li key={p.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-medium">{p.event_name} {p.edition}</h2>
                <Badge tone={p.status === "approved" ? "good" : "warn"}>{STATUS[p.status]}</Badge>
                {p.status !== "cancelled" && late > 0 && <Badge tone="warn">{late} passo(s) atrasado(s)</Badge>}
              </div>
              <p>Data: {date(p.target_date)} · planejar {p.windows.planning}, qualificar {p.windows.qualification}, campanha {p.windows.campaign} e acompanhar {p.windows.followup} dias antes
                {p.production_days === null ? " · prazo de produção não cadastrado (janelas padrão)" : ` · produção de até ${p.production_days} dias`}</p>
              {p.budget_cents !== null && <p>Orçamento informado: {brl(Number(p.budget_cents))}</p>}
              {process === "active" && p.status !== "cancelled" && !p.process_run_id && <p className="text-amber-800">Sem execução no processo (limite de 5 campanhas abertas ou versão inválida).</p>}
              {p.status_reason && <p className="text-amber-800">{p.status_reason}</p>}
              {p.id !== open?.id ? <Link className="underline" href={`?plano=${p.id}`}>Abrir</Link> : (
                <div className="mt-3 space-y-3">
                  <ol className="space-y-1">
                    {p.steps.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center gap-2">
                        <span className={s.done_at ? "line-through text-stone-500" : ""}>{date(s.due_on)} · {s.title}</span>
                        {!s.done_at && s.due_on < day && <Badge tone="warn">Atrasado</Badge>}
                        {p.status !== "cancelled" && s.key !== "aprovar" && (
                          <form action={step}>
                            <input type="hidden" name="step" value={s.id} /><input type="hidden" name="done" value={s.done_at ? "0" : "1"} />
                            <button className="underline">{s.done_at ? "Reabrir" : "Feito"}</button>
                          </form>
                        )}
                      </li>
                    ))}
                  </ol>
                  {people && (
                    <details>
                      <summary>Público: {people.eligible.length} empresa(s) elegível(is), {people.excluded.length} fora</summary>
                      <ul className="mt-2 space-y-1">
                        {people.eligible.map((m) => <li key={m.companyId}>{m.company} ({m.contact}) · {m.channels.map((c) => CHANNEL_NAME[c]).join(", ")} · {m.basis}</li>)}
                        {people.excluded.map((m) => <li key={m.companyId} className="text-stone-500">{m.company}: {m.reason}</li>)}
                      </ul>
                    </details>
                  )}
                  {result && (
                    <p>Resultado: {result.alerts} alerta(s), {result.done} concluído(s); pela página: {result.landing.leads} lead(s), {result.landing.quotes} orçamento(s)
                      {manager && `, ${result.landing.orders} pedido(s), ${brl(result.landing.revenueCents)}; informado nos alertas: ${brl(result.alertRevenueCents)}`}.
                      {before && ` Edição anterior: ${before.done} contato(s) concluído(s)${manager ? `, ${before.landing.orders} pedido(s), ${brl(before.landing.revenueCents)}` : ""}.`}</p>
                  )}
                  {manager && p.status !== "cancelled" && (
                    <div className="flex flex-wrap gap-2">
                      {p.status === "planned" && <form action={approve}><input type="hidden" name="plan" value={p.id} /><button className={buttonCls}>Aprovar e abrir alertas de contato</button></form>}
                      <form action={landing}><input type="hidden" name="plan" value={p.id} /><button className={ghostCls}>{p.landing_slug ? "Recriar página se excluída" : "Criar página em rascunho"}</button></form>
                      <form action={cancel}><input type="hidden" name="plan" value={p.id} /><button className={ghostCls}>Cancelar campanha</button></form>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
