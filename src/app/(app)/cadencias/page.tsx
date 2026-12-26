import Link from "next/link";
import { sha256 } from "@/lib/crypto";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { loadContext, loadSuppressions, purposeOf } from "@/modules/cadence/context";
import { channelBlock, CHANNEL_NAME, type Channel } from "@/modules/cadence/eligibility";
import { parseSteps, PURPOSE_LABEL, REEVALUATE_MAX, REEVALUATE_MIN, simulate } from "@/modules/cadence/rules";
import { DELIVERY_LABEL, deliveryStatus } from "@/modules/cadence/send";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { uuid } from "@/modules/crm/schemas";
import { pageNumber } from "@/modules/crm/util";
import { ContactLinks } from "../vendas/contact-links";
import { CopyButton } from "../vendas/copy-button";
import { changeEnrollment, createDefaults, enrollOpportunity, handleDraft, processDue, reevaluate, saveCadence } from "./actions";

const SIZE = 10;
const STATUS = { active: "Em andamento", paused: "Pausada", stopped: "Encerrada", done: "Concluída" } as const;
type Cadence = { id: string; name: string; purpose: keyof typeof PURPOSE_LABEL; steps: unknown; active: boolean };

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const ws = workspace.id, tz = workspace.timezone, manager = role !== "sales";
  const page = pageNumber(sp.p);
  const status = sp.status && Object.hasOwn(STATUS, sp.status) ? sp.status : "";
  let enrollmentQuery = supabase.from("cadence_enrollments")
    .select("id,cadence_id,opportunity_id,step,status,stop_reason,next_at,opportunities(title)")
    .eq("workspace_id", ws).order("started_at", { ascending: false }).order("id").range((page - 1) * SIZE, page * SIZE);
  if (status) enrollmentQuery = enrollmentQuery.eq("status", status);
  const oppId = uuid.safeParse(sp.opp).data;
  const draftPage = pageNumber(sp.r);
  let draftQuery = supabase.from("outreach_messages")
    .select("id,opportunity_id,contact_id,channel,body,context,created_at,opportunities(title),contacts(id,name,email,phone,whatsapp_permission,status)")
    .eq("workspace_id", ws).eq("status", "draft").order("created_at").order("id").range((draftPage - 1) * SIZE, draftPage * SIZE);
  if (oppId) draftQuery = draftQuery.eq("opportunity_id", oppId);
  const [cadenceQ, enrollmentQ, draftQ, suppressions, { email }, sentQ] = await Promise.all([
    supabase.from("cadences").select("id,name,purpose,steps,active").eq("workspace_id", ws).order("name"),
    enrollmentQuery,
    draftQuery,
    loadSuppressions(supabase, ws),
    loadEmailSettings(supabase, ws),
    supabase.from("outreach_messages").select("id,opportunity_id,status,context,result,occurred_at,opportunities(title)")
      .eq("workspace_id", ws).eq("channel", "email").in("status", ["sent", "failed", "bounced", "replied"])
      .order("occurred_at", { ascending: false }).limit(SIZE),
  ]);
  const failed = cadenceQ.error ?? enrollmentQ.error ?? draftQ.error ?? sentQ.error;
  if (failed) throw new Error(failed.message);
  const cadences = cadenceQ.data as Cadence[];
  const enrollments = (enrollmentQ.data ?? []).slice(0, SIZE);
  const drafts = (draftQ.data ?? []).slice(0, SIZE);
  const draftLink = (n: number) => `/cadencias?${new URLSearchParams({ ...(oppId ? { opp: oppId } : {}), r: String(n) })}`;
  const target = oppId ? await loadContext(supabase, ws, oppId) : null;
  const approach = target?.approach(workspace.name);
  const sim = cadences.find((c) => c.id === sp.sim);
  const title = (o: unknown) => (o as { title?: string } | null)?.title ?? "Oportunidade";

  return (
    <>
      <PageHeader title="Cadências" hint={email.mode === "off" ? "Passos viram tarefas e rascunhos. O envio de e-mail está desligado: você copia, usa o seu canal e registra como feito manualmente."
        : "Passos viram tarefas e rascunhos. E-mails elegíveis podem sair pelo provedor; sem chave ou trava liberada, o envio é apenas simulado."}>
        <div className="flex flex-wrap gap-2">
          <form action={processDue}><button className={ghostCls}>Processar passos vencidos</button></form>
          <Link className={ghostCls} href="/hoje">Central comercial</Link>
          {manager && <Link className={ghostCls} href="/configuracoes/email">E-mail e expediente</Link>}
        </div>
      </PageHeader>
      <Flash params={sp} />

      {target && approach && oppId && (
        <div className="mb-4"><Card title={`Mensagem e inscrição: ${target.name}`}>
          <p className="text-sm">{approach.label} — base: {approach.evidence}</p>
          <p className="my-2 whitespace-pre-wrap break-words rounded-md bg-stone-50 p-2 text-sm">{approach.text}</p>
          {target.opp.needs_triage || target.protectedAccount || target.blocked ? (
            <p className="text-sm text-amber-900">Contato bloqueado: {target.blocked ?? "carteira protegida"}.</p>
          ) : (
            <>
              {target.contact ? <ContactLinks contact={target.contact} suppressions={suppressions} purpose={purposeOf(target)}
                text={approach.text} opportunityId={oppId} back={`/cadencias?opp=${oppId}`} />
                : <p className="text-sm">Sem contato. <CopyButton text={approach.text} /></p>}
              {!cadences.length ? <p className="mt-3 text-sm">Crie as cadências padrão abaixo antes de inscrever.</p> : (
                <form action={enrollOpportunity} className="mt-3 grid gap-2 sm:grid-cols-3">
                  <input type="hidden" name="opportunity_id" value={oppId} />
                  <Field label="Cadência"><select className={inputCls} name="cadence_id">
                    {cadences.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                  <Field label="Contato"><select className={inputCls} name="contact_id" defaultValue={target.contact?.id ?? ""}><option value="">A identificar</option>
                    {target.contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                  <button className={buttonCls + " self-end"}>Inscrever</button>
                </form>
              )}
            </>
          )}
        </Card></div>
      )}

      <h2 className="mb-2 font-medium">Rascunhos pendentes (mais antigos primeiro)</h2>
      {!drafts.length ? <Empty>Nenhum rascunho pendente.</Empty> : (
        <div className="space-y-3">{drafts.map((m) => {
          const contact = m.contacts as unknown as Parameters<typeof channelBlock>[1];
          const context = m.context as { purpose?: keyof typeof PURPOSE_LABEL; approach?: string; evidence?: string; simulated_at?: string };
          const block = channelBlock(m.channel as Channel, contact, suppressions, context.purpose ?? "prospecting");
          return (
            <Card key={m.id} title={`${title(m.opportunities)} · ${CHANNEL_NAME[m.channel as Channel]}`}>
              <p className="text-xs text-stone-600">{[context.simulated_at && "Simulado (nada saiu)", context.approach, context.evidence && `base: ${context.evidence}`, date(m.created_at, tz)].filter(Boolean).join(" · ")}</p>
              {block && <p className="text-sm text-amber-900">Não elegível: {block}.</p>}
              <form action={handleDraft} className="mt-2 space-y-2">
                <input type="hidden" name="id" value={m.id} />
                <input type="hidden" name="shown" value={sha256(m.body)} />
                <textarea className={inputCls} name="body" rows={4} defaultValue={m.body} aria-label="Texto do rascunho" />
                <input className={inputCls} name="result" placeholder="Resultado (opcional)" aria-label="Resultado do contato" />
                <div className="flex flex-wrap gap-2">
                  <button className={buttonCls} name="action" value="done" disabled={!!block}>Feito manualmente</button>
                  {m.channel === "email" && email.mode !== "off" && <button className={ghostCls} name="action" value="send" disabled={!!block}>Enviar por e-mail</button>}
                  <button className={ghostCls} name="action" value="save">Salvar texto</button>
                  <button className={ghostCls} name="action" value="discard">Descartar</button>
                  {!block && <CopyButton text={m.body} />}
                  <Link className="self-center text-sm underline" href={`/cadencias?opp=${m.opportunity_id}`}>Contato e canais</Link>
                </div>
              </form>
            </Card>
          );
        })}</div>
      )}

      {(draftPage > 1 || (draftQ.data?.length ?? 0) > SIZE) && (
        <nav aria-label="Paginação dos rascunhos" className="mt-3 flex gap-2">
          {draftPage > 1 && <Link className={ghostCls} href={draftLink(draftPage - 1)}>Anteriores</Link>}
          {(draftQ.data?.length ?? 0) > SIZE && <Link className={ghostCls} href={draftLink(draftPage + 1)}>Próximos</Link>}
        </nav>
      )}

      {!!sentQ.data?.length && (
        <>
          <h2 className="mb-2 mt-6 font-medium">E-mails pelo provedor (últimos)</h2>
          <ul className="space-y-2">{sentQ.data.map((m) => (
            <li key={m.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
              <Link className="underline" href={`/funil/${m.opportunity_id}`}>{title(m.opportunities)}</Link>{" "}
              <Badge tone={m.status === "failed" || m.status === "bounced" ? "warn" : "good"}>{DELIVERY_LABEL[deliveryStatus(m)]}</Badge>{" "}
              {m.occurred_at && date(m.occurred_at, tz)}{m.result ? ` · ${m.result}` : ""}
            </li>))}</ul>
        </>
      )}

      <h2 className="mb-2 mt-6 font-medium">Inscrições</h2>
      <form className="mb-3 flex flex-wrap gap-2">
        <select className={inputCls + " sm:max-w-48"} name="status" defaultValue={status} aria-label="Situação"><option value="">Todas</option>
          {Object.entries(STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!enrollments.length ? <Empty>Nenhuma inscrição. Abra uma oportunidade em <Link className="underline" href="/hoje">Central comercial</Link> e escolha “Mensagem e cadência”.</Empty> : (
        <ul className="space-y-2">{enrollments.map((e) => {
          const c = cadences.find((x) => x.id === e.cadence_id);
          const total = parseSteps(c?.steps).length;
          return (
            <li key={e.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
              <p><Link className="font-medium underline" href={`/funil/${e.opportunity_id}`}>{title(e.opportunities)}</Link> · {c?.name}</p>
              <p className="my-1 flex flex-wrap gap-1">
                <Badge tone={e.status === "active" ? "good" : e.status === "paused" ? "warn" : "neutral"}>{STATUS[e.status as keyof typeof STATUS]}</Badge>
                <Badge>Passos preparados: {e.step} de {total}</Badge>
                {e.next_at && <Badge>Próximo: {date(e.next_at, tz)}</Badge>}
                {e.stop_reason && <Badge tone="warn">{e.stop_reason}</Badge>}
              </p>
              {(e.status === "active" || e.status === "paused") && (
                <form action={changeEnrollment} className="flex flex-wrap gap-2">
                  <input type="hidden" name="id" value={e.id} />
                  <button className={ghostCls} name="action" value={e.status === "active" ? "pause" : "resume"}>{e.status === "active" ? "Pausar" : "Retomar"}</button>
                  <button className={ghostCls} name="action" value="stop">Encerrar</button>
                </form>
              )}
              {e.status === "done" && (
                <details><summary className="cursor-pointer">Agendar nova avaliação ({REEVALUATE_MIN} a {REEVALUATE_MAX} dias)</summary>
                  <form action={reevaluate} className="mt-2 grid gap-2 sm:grid-cols-3">
                    <input type="hidden" name="id" value={e.id} />
                    <Field label="Em quantos dias"><input className={inputCls} type="number" name="days" min={REEVALUATE_MIN} max={REEVALUATE_MAX} defaultValue={60} /></Field>
                    <Field label="Justificativa"><input className={inputCls} name="justification" minLength={10} required /></Field>
                    <button className={ghostCls + " self-end"}>Agendar</button>
                  </form>
                </details>
              )}
            </li>
          );
        })}</ul>
      )}
      <Pagination page={page} hasNext={(enrollmentQ.data?.length ?? 0) > SIZE} base={`/cadencias?status=${status}`} />

      <h2 className="mb-2 mt-6 font-medium">Modelos de cadência</h2>
      {manager && !cadences.length && <form action={createDefaults} className="mb-2"><button className={buttonCls}>Criar cadências padrão</button></form>}
      {!cadences.length ? <Empty>Nenhuma cadência criada.{!manager && " Peça à gestão comercial para criar."}</Empty> : (
        <div className="space-y-2">{cadences.map((c) => {
          const steps = parseSteps(c.steps);
          return (
            <Card key={c.id} title={`${c.name} (${PURPOSE_LABEL[c.purpose]})${c.active ? "" : " — desativada"}`}>
              <p className="text-sm">{steps.map((s) => `D${s.day} ${CHANNEL_NAME[s.channel]}: ${s.title}`).join(" · ")}</p>
              <Link className="text-sm underline" href={`/cadencias?sim=${c.id}#simulacao`}>Simular</Link>
              {manager && (
                <details className="mt-2 text-sm"><summary className="cursor-pointer">Configurar</summary>
                  <form action={saveCadence} className="mt-2 space-y-3">
                    <input type="hidden" name="id" value={c.id} /><input type="hidden" name="count" value={steps.length} />
                    {steps.map((s, i) => (
                      <fieldset key={i} className="grid gap-2 border-t border-stone-100 pt-2 sm:grid-cols-3">
                        <Field label="Dia"><input className={inputCls} type="number" min={0} max={365} name={`day_${i}`} defaultValue={s.day} /></Field>
                        <Field label="Canal"><select className={inputCls} name={`channel_${i}`} defaultValue={s.channel}>
                          {Object.entries(CHANNEL_NAME).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
                        <Field label="Título"><input className={inputCls} name={`title_${i}`} defaultValue={s.title} required /></Field>
                        <label className="block text-sm sm:col-span-3"><span className="mb-1 block text-stone-700">Texto (vazio = mensagem pelo contexto; aceita {"{empresa}"} e {"{minha_empresa}"})</span>
                          <textarea className={inputCls} rows={2} name={`template_${i}`} defaultValue={s.template} /></label>
                      </fieldset>
                    ))}
                    <label className="flex gap-2"><input type="checkbox" name="active" defaultChecked={c.active} /> Ativa</label>
                    <button className={ghostCls}>Salvar cadência</button>
                  </form>
                </details>
              )}
            </Card>
          );
        })}</div>
      )}
      {sim && (
        <section id="simulacao" className="mt-4"><Card title={`SIMULAÇÃO — ${sim.name}`}>
          <p className="mb-2 text-sm text-amber-900">Simulação: nada é gravado, nenhuma tarefa é criada e nada é enviado. Datas como se a inscrição fosse agora.</p>
          <ol className="space-y-1 text-sm">{simulate(parseSteps(sim.steps), new Date()).map((s) => (
            <li key={`${s.day}-${s.title}`}>{date(s.at, tz)} · D{s.day} · {CHANNEL_NAME[s.channel]} · {s.title}</li>))}</ol>
        </Card></section>
      )}
    </>
  );
}
