import Link from "next/link";
import { Badge, buttonCls, Empty, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { MemoryContext } from "@/components/memory-context";
import { requireContext } from "@/lib/auth";
import { memoryForCompanies } from "@/modules/companies/memory-context";
import { brl, date, today } from "@/lib/format";
import { marginOutlook } from "@/modules/kits/margin-outlook";
import { COMMERCIAL } from "@/lib/roles";
import { AGENTS, agentDef } from "@/modules/agents/registry";
import { commercialMembers } from "@/modules/crm/server";
import { stepState } from "@/modules/seasonal/rules";
import { CHANNEL_NAME } from "@/modules/cadence/eligibility";
import { audience, loadPlans, missingTable, planResult, playbookState, suggestions, UNAVAILABLE } from "@/modules/seasonal/service";
import { loadLinks, pendingRemovals, unpausedPlans, type Link as PlanLink } from "@/modules/seasonal/links";
import { approve, cancel, landing, linkAd, owner, pauseAds, prepare, removed, step } from "./actions";

const STATUS = { planned: "Aguardando aprovação", approved: "Aprovada", on_hold: "Suspensa", cancelled: "Cancelada" } as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ plano?: string; icp?: string; ok?: string; erro?: string }> }) {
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
  const unpaused = await unpausedPlans(supabase, workspace.id);
  const toRemove = await pendingRemovals(supabase, workspace.id);
  const open = plans.find((p) => p.id === params.plano);
  const team = open ? await commercialMembers(workspace.id) : [];
  const ownerName = (s: { owner_id?: string | null; owner_agent?: string | null }) => (s.owner_agent ? `agente ${agentDef(s.owner_agent)?.label ?? s.owner_agent}`
    : s.owner_id ? team.find((t) => t.userId === s.owner_id)?.email ?? "pessoa fora da equipe comercial" : "sem responsável");
  const icp = params.icp === "1";
  const people = open && open.status !== "cancelled" ? await audience(supabase, workspace.id, open.id, workspace.timezone, { prospects: icp }) : null;
  // Só preferências declaradas (finalidade marketing), para a equipe: não entram em peça pública nem em prompt.
  const preferences = await memoryForCompanies(supabase, workspace.id, people?.eligible.map((m) => m.companyId) ?? [], "marketing", today(workspace.timezone), 20);
  const links = open ? await loadLinks(supabase, workspace.id, open.id) : null;
  const campaigns = links && manager ? ((await supabase.from("campaigns").select("id,name,status").eq("workspace_id", workspace.id)
    .order("name").limit(200)).data ?? []) as { id: string; name: string; status: string }[] : [];
  const campaignName = new Map(campaigns.map((c) => [c.id, c.name]));
  const margin = open && manager ? await marginOutlook(supabase, workspace.id, { categoryId: open.category_id }) : null;
  const result = open ? await planResult(supabase, workspace.id, open) : null;
  const suggested = open ? await suggestions(supabase, workspace.id, open) : null;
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
                {unpaused.has(p.id) && <Badge tone="bad">Anúncio sem pausa confirmada</Badge>}
                {toRemove.has(p.id) && <Badge tone="bad">Retirada manual pendente</Badge>}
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
                        <Badge tone={["atrasado", "feito com atraso"].includes(stepState(s, p.steps, p.status, day, workspace.timezone)) ? "warn" : "neutral"}>{stepState(s, p.steps, p.status, day, workspace.timezone)}</Badge>
                        <span className="text-stone-600">Prazo (SLA): {date(s.due_on)} · {ownerName(s)}</span>
                        {manager && p.status !== "cancelled" && (
                          <form action={owner} className="flex gap-1">
                            <input type="hidden" name="step" value={s.id} />
                            <select name="owner" aria-label={`Responsável por ${s.title}`} className={inputCls} defaultValue={s.owner_agent ? `agent:${s.owner_agent}` : s.owner_id ?? ""}>
                              <option value="">Sem responsável</option>
                              {team.map((t) => <option key={t.userId} value={t.userId}>{t.email}</option>)}
                              {AGENTS.map((a) => <option key={a.key} value={`agent:${a.key}`}>Agente: {a.label}</option>)}
                            </select>
                            <button className="underline">Salvar</button>
                          </form>
                        )}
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
                        {people.eligible.map((m) => (
                          <li key={m.companyId}>{m.company} ({m.contact}) · {m.channels.map((c) => CHANNEL_NAME[c]).join(", ")} · {m.basis}
                            <MemoryContext memory={preferences.get(m.companyId)} />
                          </li>
                        ))}
                        {people.excluded.map((m) => <li key={m.companyId} className="text-stone-500">{m.company}: {m.reason}</li>)}
                      </ul>
                    </details>
                  )}
                  {p.status !== "cancelled" && (
                    <p><Link className="underline" href={`?plano=${p.id}${icp ? "" : "&icp=1"}`}>
                      {icp ? "Ver só quem já comprou" : "Incluir perfil ideal e sinais no público"}</Link></p>
                  )}
                  {margin && <p>Antes de propor promoção ou verba: {margin.label}.</p>}
                  {suggested && manager && (
                    <p>Orçamento sugerido: {suggested.budget ? `${brl(suggested.budget.cents)} (${suggested.budget.basis})` : "não informado"}.</p>
                  )}
                  {suggested && (
                    <p>Kits sugeridos: {suggested.kits.length ? suggested.kits.map((k) => `${k.name} (ocasião ${k.occasion})`).join(", ") : "não informado"}.</p>
                  )}
                  {links && links.length > 0 && <PlanLinks links={links} names={campaignName} manager={manager} />}
                  {result && (
                    <p>Resultado: {result.alerts} alerta(s), {result.done} concluído(s); pela página: {result.landing.leads} lead(s), {result.landing.quotes} orçamento(s)
                      {manager && `, ${result.landing.orders} pedido(s), ${brl(result.landing.revenueCents)}; informado nos alertas: ${brl(result.alertRevenueCents)}`}.
                      {before && ` Edição anterior: ${before.done} contato(s) concluído(s)${manager ? `, ${before.landing.orders} pedido(s), ${brl(before.landing.revenueCents)}` : ""}.`}</p>
                  )}
                  {manager && links && (
                    <div className="flex flex-wrap items-center gap-2">
                      {p.status === "approved" && <form action={prepare}><input type="hidden" name="plan" value={p.id} /><button className={ghostCls}>Preparar rascunhos que faltam</button></form>}
                      {p.status !== "cancelled" && campaigns.length > 0 && (
                        <form action={linkAd} className="flex flex-wrap gap-2">
                          <input type="hidden" name="plan" value={p.id} />
                          <select name="campaign" aria-label="Anúncio existente" className={inputCls}>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                          <button className={ghostCls}>Ligar anúncio</button>
                        </form>
                      )}
                      {role === "owner" && links.some((l) => l.kind === "campaign" && l.state.startsWith("pause_")) && (
                        <form action={pauseAds}><input type="hidden" name="plan" value={p.id} /><button className={ghostCls}>Pausar anúncios ligados</button></form>
                      )}
                    </div>
                  )}
                  {manager && p.status !== "cancelled" && (
                    <div className="flex flex-wrap gap-2">
                      {p.status === "planned" && <form action={approve}><input type="hidden" name="plan" value={p.id} />{icp && <input type="hidden" name="prospects" value="1" />}<button className={buttonCls}>{icp ? "Aprovar com perfil ideal e sinais" : "Aprovar, abrir alertas e preparar rascunhos"}</button></form>}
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

const AD_STATE: Record<PlanLink["state"], string> = {
  linked: "ligado", paused: "pausado (conferido na plataforma)", pause_pending: "pausa pendente", pause_uncertain: "pausa não confirmada",
  pause_failed: "não pausado", unpublish_pending: "retirada manual pendente", unpublished: "retirada informada",
};

const RemovalState = ({ state }: { state: PlanLink["state"] }) =>
  <Badge tone={state === "unpublished" ? "good" : "bad"}>{state === "unpublished" ? "fora do ar" : AD_STATE[state]}</Badge>;

/** O que a campanha preparou e o que ainda precisa ser retirado. */
function PlanLinks({ links, names, manager }: { links: PlanLink[]; names: Map<string, string>; manager: boolean }) {
  return (
    <ul className="space-y-1">
      {links.filter((l) => l.ref_id).map((l) => (
        <li key={l.id} className="flex flex-wrap items-center gap-2">
          {l.kind === "campaign" && <><Link className="underline" href={`/anuncios/${l.ref_id}`}>Anúncio {names.get(l.ref_id!) ?? ""}</Link><Badge tone={l.state.startsWith("pause_") ? "warn" : "neutral"}>{AD_STATE[l.state]}</Badge></>}
          {l.kind === "brief" && <Link className="underline" href={`/estudio/briefing/${l.ref_id}`}>Peças em rascunho (briefing)</Link>}
          {l.kind === "material" && <><Link className="underline" href={`/marketing/materiais/${l.ref_id}`}>Material preparado</Link>{l.state !== "linked" && <RemovalState state={l.state} />}</>}
          {l.kind === "landing" && <><span>Página da campanha</span><RemovalState state={l.state} /></>}
          {l.kind === "publication" && <><span>Publicação</span><Badge tone={l.state === "unpublished" ? "good" : "warn"}>{AD_STATE[l.state]}</Badge></>}
          {l.detail && <span className="break-all text-stone-600">{l.detail}</span>}
          {manager && l.state === "unpublish_pending" && <form action={removed}><input type="hidden" name="link" value={l.id} /><button className="underline">Já retirei</button></form>}
        </li>
      ))}
    </ul>
  );
}
