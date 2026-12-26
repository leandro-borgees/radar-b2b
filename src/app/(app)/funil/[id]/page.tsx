import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { Trail } from "@/components/trail";
import { requireContext } from "@/lib/auth";
import { loadContext, purposeOf } from "@/modules/cadence/context";
import { channelBlock } from "@/modules/cadence/eligibility";
import { brl, date, today } from "@/lib/format";
import { confirmedParams, loadConfirmed, quotePath } from "@/modules/meetings/confirmed";
import { COMMERCIAL } from "@/lib/roles";
import { uuid } from "@/modules/crm/schemas";
import { workspaceMembers } from "@/modules/crm/server";
import { ensureStages, isProtected } from "@/modules/crm/service";
import { StageMove } from "@/modules/crm/stage-move";
import { SIGNAL_LABEL, type Origin, type Signal } from "@/modules/crm/types";
import { CHANNEL_LABEL, CHANNELS, isoToZoned, viability } from "@/modules/crm/util";
import { addTask, logActivity, moveOpportunity, openWhatsApp, pinOrigin, saveViability, prepareAttachmentUpload, toggleTask, updateOpportunity, uploadAttachment } from "../actions";
import { DirectUploadForm } from "@/components/direct-upload-form";

const KIND: Record<string, string> = {
  stage: "Mudança de etapa", contact_manual: "Contato manual", return_manual: "Retorno do cliente", note: "Anotação",
  whatsapp_click: "Clique no WhatsApp", viability: "Viabilidade",
};

export default async function Page({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const ws = workspace.id, tz = workspace.timezone;
  const { data: o } = await supabase.from("opportunities")
    .select("id,title,company_id,contact_id,stage_id,owner_id,signal,signal_reason,first_origin,attributed_origin,desired_delivery,approach_by,viability_note,next_action,next_action_at,loss_reason,needs_triage,companies(id,name)")
    .eq("workspace_id", ws).eq("id", id.data).maybeSingle();
  if (!o) notFound();
  const contactFilter = [o.company_id && `company_id.eq.${o.company_id}`, o.contact_id && `id.eq.${o.contact_id}`].filter(Boolean).join(",");
  const [stages, everyone, activities, tasks, files, contacts, protectedAccount] = await Promise.all([
    ensureStages(supabase, ws), workspaceMembers(ws),
    supabase.from("activities").select("id,kind,body,actor_id,occurred_at").eq("workspace_id", ws).eq("opportunity_id", o.id).order("occurred_at", { ascending: false }).limit(100),
    supabase.from("tasks").select("id,title,due_at,done_at").eq("workspace_id", ws).eq("opportunity_id", o.id).order("done_at", { nullsFirst: true }).order("due_at").limit(100),
    supabase.from("attachments").select("id,file_name,size_bytes").eq("workspace_id", ws).eq("opportunity_id", o.id).order("created_at", { ascending: false }),
    contactFilter ? supabase.from("contacts").select("id,name,phone,whatsapp_permission").eq("workspace_id", ws).or(contactFilter).order("name").limit(200) : null,
    o.company_id ? isProtected(supabase, ws, o.company_id) : false,
  ]);
  const members = everyone.filter((m) => !m.revokedAt && (COMMERCIAL as string[]).includes(m.role));
  const company = o.companies as unknown as { id: string; name: string } | null;
  const people = contacts?.data ?? [];
  const eligibility = await loadContext(supabase, ws, o.id);
  const reachable = eligibility.contacts.filter((c) => people.some((p) => p.id === c.id)
    && !channelBlock("whatsapp", c, eligibility.suppressions, purposeOf(eligibility)));
  const first = o.first_origin as Origin, pinned = o.attributed_origin as Origin;
  const v = viability(o.desired_delivery, today(tz), workspace.commercial_rules);
  const actor = (uid: string | null) => everyone.find((m) => m.userId === uid)?.email ?? "Sistema";
  const blocked = o.needs_triage || protectedAccount;
  const hidden = <input type="hidden" name="id" value={o.id} />;
  const confirmed = await loadConfirmed(supabase, ws, o.id);
  const hasConfirmed = !!(confirmed?.quantity || confirmed?.budgetCents || confirmed?.productId);
  const confirmedProduct = confirmed?.productId
    ? (await supabase.from("products").select("name").eq("workspace_id", ws).eq("id", confirmed.productId).maybeSingle()).data?.name : null;

  return (
    <>
      <PageHeader title={o.title} hint={`${SIGNAL_LABEL[o.signal as Signal]} · ${o.signal_reason}`}>
        <div className="flex flex-wrap gap-2">
          <Link className={ghostCls} href={`/cadencias?opp=${o.id}`}>Mensagem e cadência</Link>
          <Link className={ghostCls} href="/funil">Voltar ao funil</Link>
        </div>
      </PageHeader>
      <Flash params={await searchParams} />
      <Trail db={supabase} ws={ws} role={role} opportunityId={o.id} here={`/funil/${o.id}`} />
      <div className="mb-4 flex flex-wrap gap-2">
        {company && <Link className="text-sm underline" href={`/empresas/${company.id}`}>{company.name}</Link>}
        {o.needs_triage && <Badge tone="warn">Aguardando triagem</Badge>}
        {protectedAccount && <Badge tone="warn">Conta protegida</Badge>}
        {o.loss_reason && <Badge tone="bad">Perda: {o.loss_reason}</Badge>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Etapa">
          <StageMove action={moveOpportunity} id={o.id} current={o.stage_id} stages={stages} />
        </Card>
        <Card title="WhatsApp">
          {blocked ? <p className="text-sm">Contato bloqueado pela carteira protegida até haver liberação da gestão.</p>
            : !reachable.length ? <Empty>Nenhum contato liberado para WhatsApp: é preciso telefone e permissão registrada; descadastrados e suprimidos ficam de fora.</Empty> : (
              <form action={openWhatsApp} className="space-y-2">
                {hidden}
                <Field label="Contato"><select className={inputCls} name="contact_id" defaultValue={reachable.find((c) => c.id === o.contact_id)?.id}>
                  {reachable.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.phone})</option>)}</select></Field>
                <Field label="Rascunho"><textarea className={inputCls} name="draft" rows={4} required maxLength={1500}
                  defaultValue={`Olá! Aqui é da ${workspace.name}. Gostaria de conversar sobre ${o.title}.`} /></Field>
                <button className={buttonCls}>Abrir no WhatsApp</button>
                <p className="text-xs text-stone-600">Registra o clique. O envio acontece (ou não) no WhatsApp.</p>
              </form>
            )}
        </Card>
        <Card title="Dados e prazo de retorno">
          <form action={updateOpportunity} className="grid gap-3">
            {hidden}
            <Field label="Título"><input className={inputCls} name="title" defaultValue={o.title} required /></Field>
            <Field label="Responsável"><select className={inputCls} name="owner_id" defaultValue={o.owner_id ?? ""}><option value="">Sem responsável</option>
              {members.map((m) => <option key={m.userId} value={m.userId}>{m.email}</option>)}</select></Field>
            <Field label="Contato principal"><select className={inputCls} name="contact_id" defaultValue={o.contact_id ?? ""}><option value="">Sem contato</option>
              {people.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <Field label="Entrega desejada"><input className={inputCls} type="date" name="desired_delivery" defaultValue={o.desired_delivery ?? ""} /></Field>
            <Field label="Abordar até"><input className={inputCls} type="date" name="approach_by" defaultValue={o.approach_by ?? ""} /></Field>
            <Field label="Próxima ação"><input className={inputCls} name="next_action" defaultValue={o.next_action ?? ""} /></Field>
            <Field label="Prazo de retorno"><input className={inputCls} type="datetime-local" name="next_action_at"
              defaultValue={o.next_action_at ? isoToZoned(o.next_action_at, tz) : ""} /></Field>
            <button className={buttonCls}>Salvar</button>
          </form>
        </Card>
        <Card title="Registrar contato ou retorno">
          <form action={logActivity} className="grid gap-3">
            {hidden}
            <Field label="Tipo"><select className={inputCls} name="kind"><option value="contact_manual">Contato que fizemos</option>
              <option value="return_manual">Retorno do cliente</option><option value="note">Anotação interna</option></select></Field>
            <Field label="O que aconteceu"><textarea className={inputCls} name="body" rows={3} required /></Field>
            <Field label="Próxima ação (opcional)"><input className={inputCls} name="next_action" /></Field>
            <Field label="Novo prazo de retorno (opcional)"><input className={inputCls} type="datetime-local" name="next_action_at" /></Field>
            <button className={buttonCls}>Registrar</button>
          </form>
        </Card>
        {hasConfirmed && confirmed && (
          <Card title="Confirmado na revisão da reunião">
            <p className="text-sm">Quantidade: {confirmed.quantity ?? "não informada"} · orçamento total: {confirmed.budgetCents ? brl(confirmed.budgetCents) : "não informado"} · produto: {confirmedProduct ?? "não informado"}</p>
            <p className="mt-2 flex flex-wrap gap-3 text-sm">
              <Link className="underline" href={quotePath(o.id, confirmed)}>Gerar cotação</Link>
              <Link className="underline" href={`/kits/configurar?${new URLSearchParams({ opportunity: o.id, ...confirmedParams(confirmed, "kit") })}`}>Configurar kit</Link>
            </p>
          </Card>
        )}
        <Card title="Viabilidade de prazo">
          <p className="text-sm">{v.ok === null ? `Sem data de entrega. Ciclo estimado: ${v.needed} dias corridos.`
            : `${v.available} dias até a entrega; ciclo estimado de ${v.needed} dias corridos.`}{" "}
            {v.ok !== null && <Badge tone={v.ok ? "good" : "bad"}>{v.ok ? "Cabe no prazo" : "Prazo apertado"}</Badge>}</p>
          {o.viability_note && <p className="my-2 text-sm"><strong>Registro atual:</strong> {o.viability_note}</p>}
          <form action={saveViability} className="mt-3 grid gap-3">
            {hidden}
            <Field label="Parecer"><select className={inputCls} name="verdict"><option>Viável</option><option>Viável com ressalvas</option><option>Inviável</option></select></Field>
            <Field label="Justificativa"><textarea className={inputCls} name="justification" minLength={10} required /></Field>
            <button className={buttonCls}>Registrar parecer</button>
          </form>
        </Card>
        <Card title="Origem">
          <p className="text-sm">Primeira origem: <strong>{CHANNEL_LABEL[first?.channel] ?? "Desconhecida"}</strong>{first?.utm_campaign && ` · ${first.utm_campaign}`}</p>
          <p className="text-sm">Origem fixada: <strong>{CHANNEL_LABEL[pinned?.channel] ?? "Desconhecida"}</strong></p>
          {role !== "sales" && (
            <form action={pinOrigin} className="mt-3 flex gap-2">
              {hidden}
              <select className={inputCls} name="channel" defaultValue={pinned?.channel} aria-label="Origem fixada">
                {CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}</select>
              <button className={ghostCls}>Fixar</button>
            </form>
          )}
        </Card>
        <Card title="Tarefas">
          {!tasks.data?.length ? <Empty>Nenhuma tarefa.</Empty> : (
            <ul className="space-y-2 text-sm">{tasks.data.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-2">
                <span className={t.done_at ? "line-through text-stone-500" : ""}>{t.title}{t.due_at && ` · ${date(t.due_at, tz)}`}</span>
                <form action={toggleTask}>{hidden}<input type="hidden" name="task_id" value={t.id} /><input type="hidden" name="done" value={t.done_at ? "0" : "1"} />
                  <button className={ghostCls}>{t.done_at ? "Reabrir" : "Concluir"}</button></form>
              </li>))}</ul>
          )}
          <form action={addTask} className="mt-3 grid gap-2">
            {hidden}
            <Field label="Nova tarefa"><input className={inputCls} name="title" required /></Field>
            <Field label="Prazo"><input className={inputCls} type="datetime-local" name="due_at" /></Field>
            <button className={ghostCls}>Adicionar tarefa</button>
          </form>
        </Card>
        <Card title="Anexos">
          {!files.data?.length ? <Empty>Nenhum anexo.</Empty> : (
            <ul className="space-y-1 text-sm">{files.data.map((f) => (
              <li key={f.id}><a className="underline" href={`/funil/${o.id}/anexos/${f.id}`}>{f.file_name}</a> ({Math.ceil(f.size_bytes / 1024)} KB)</li>))}</ul>
          )}
          <DirectUploadForm prepare={prepareAttachmentUpload} finalize={uploadAttachment} hidden={{ id: o.id }}
            accept="image/png,image/jpeg,image/webp,application/pdf" label="PNG, JPG, WEBP ou PDF até 25 MB"
            button="Enviar anexo (até 25 MB)" className="mt-3 grid gap-2" inputClassName={inputCls} buttonClassName={ghostCls} />
        </Card>
      </div>
      <div className="mt-4"><Card title="Histórico">
        {!activities.data?.length ? <Empty>Sem registros ainda.</Empty> : (
          <ol className="space-y-2 text-sm">{activities.data.map((a) => (
            <li key={a.id} className="border-t border-stone-100 pt-2">
              <p className="text-xs text-stone-600">{date(a.occurred_at, tz)} · {KIND[a.kind] ?? a.kind} · {actor(a.actor_id)}</p>
              <p className="whitespace-pre-wrap break-words">{a.body}</p>
            </li>))}</ol>
        )}
      </Card></div>
    </>
  );
}
