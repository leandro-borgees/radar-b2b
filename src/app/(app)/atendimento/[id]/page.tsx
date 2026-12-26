import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, Empty, Field, Flash, PageHeader, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { MemoryContext } from "@/components/memory-context";
import { Trail } from "@/components/trail";
import { requireContext } from "@/lib/auth";
import { uuid } from "@/modules/crm/schemas";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { FIELDS, fieldLabel } from "@/modules/attendance/rules";
import { loadLead, loadSaved } from "@/modules/attendance/service";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { memoryForOpportunities } from "@/modules/companies/memory-context";
import { inboundSince, slaDueAt, slaState } from "@/modules/scoring/sla";
import { isWhatsApp } from "@/modules/whatsapp/conversations";
import { manualBlock } from "@/modules/whatsapp/manual";
import { WaDraft } from "../../whatsapp/wa-draft";
import { qualifyNow, quoteDraft, mailHandled, registerResponse, saveFields, confirmCorrection } from "../actions";

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  if (!uuid.safeParse(id).success) notFound();
  const lead = await loadLead(supabase, workspace.id, id);
  if (!lead) notFound();
  const saved = await loadSaved(supabase, workspace.id, id);
  const { data: quotes } = await supabase.from("quotes").select("id").eq("workspace_id", workspace.id).eq("opportunity_id", id).limit(1);
  const memory = (await memoryForOpportunities(supabase, workspace.id, [id], "attendance", today(workspace.timezone))).get(id);
  const { opp, conversations, messages, request, contact } = lead;
  const at = (v: string | null) => (v ? new Date(v).toISOString() : null);
  const since = inboundSince({ ...opp, inbound_at: at(opp.inbound_at), created_at: at(opp.created_at)! });
  const responded = at(opp.first_response_at);
  const { calendar } = await loadEmailSettings(supabase, workspace.id);
  const state = since ? slaState(since, responded, workspace.timezone, new Date(), calendar) : null;

  const mail = conversations.filter((c) => c.phone.startsWith("mail:"));
  const conversation = conversations.filter((c) => isWhatsApp(c.phone)).sort((a, b) => String(b.last_inbound_at ?? "").localeCompare(String(a.last_inbound_at ?? "")))[0];
  const phone = contact?.phone?.replace(/\D/g, "");
  const blocked = !conversation && phone
    ? await manualBlock(supabase, workspace.id, { phone, permission: contact!.whatsapp_permission, lastInboundAt: null })
    : null;
  const fields = saved?.data.fields ?? {};
  const rec = saved?.data.recommendations;
  const hidden = <input type="hidden" name="id" value={id} />;

  return (
    <>
      <PageHeader title={opp.title} hint={since ? `Entrada: ${date(since, workspace.timezone)}` : "Sem entrada registrada"}>
        <Link className={ghostCls} href="/atendimento">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <Trail db={supabase} ws={workspace.id} role={role} opportunityId={id} here={`/atendimento/${id}`} />
      <p className="mb-4 flex flex-wrap gap-2 text-sm">
        {state && <Badge tone={state === "overdue" ? "bad" : state === "met" ? "good" : "warn"}>
          {responded ? `Respondido ${state === "met" ? "no prazo" : "com atraso"}: ${date(responded, workspace.timezone)}`
            : `Responder até ${date(slaDueAt(since!, workspace.timezone, calendar), workspace.timezone)}${state === "overdue" ? " (atrasado)" : ""}`}
        </Badge>}
        {saved?.needs_human && <Badge tone="warn">Precisa de pessoa</Badge>}
        {contact?.whatsapp_permission === "opted_out" && <Badge tone="bad">Pediu para sair</Badge>}
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card title="Encaminhamento">
            {saved ? (
              <div className="space-y-1 text-sm">
                <p>{saved.summary}</p>
                {saved.data.intent && <p><strong>Intenção:</strong> {saved.data.intent}</p>}
                {saved.handoff_reason && <p><strong>Motivo:</strong> {saved.handoff_reason}</p>}
                <p><strong>Próxima ação:</strong> {saved.data.nextAction ?? "não informada"}</p>
                {saved.missing.length > 0 && <p><strong>Falta:</strong> {saved.missing.map(fieldLabel).join(", ")}</p>}
                <p className="text-stone-600">{saved.data.source === "ai" ? "Com apoio de IA" : "Por regras"} · {date(saved.updated_at, workspace.timezone)}</p>
              </div>
            ) : <Empty>Ainda não qualificado.</Empty>}
            {saved?.data.review && (
              <div className="mt-2 border-t border-stone-200 pt-2 text-sm">
                <p><strong>Uso interno:</strong> confiança {saved.data.review.confidence}{saved.data.review.needsReview ? " · precisa de revisão" : ""}</p>
                {saved.data.review.reasons.length > 0 && <ul className="list-disc pl-5">{saved.data.review.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
                <details><summary className="cursor-pointer underline">Fontes de cada dado</summary>
                  <ul>{saved.data.review.evidence.map((e) => <li key={e.field}>{fieldLabel(e.field)}: {e.value} ({e.source}){e.quote ? ` · “${e.quote}”` : ""}</li>)}</ul>
                </details>
                {saved.data.review.corrections.map((c) => (
                  <form key={c.field} action={confirmCorrection} className="mt-2">
                    {hidden}<input type="hidden" name="field" value={c.field} /><input type="hidden" name="to" value={c.to} />
                    <p>{fieldLabel(c.field)}: {c.from ?? "não informado"} → {c.to}. Cliente escreveu: “{c.quote}”</p>
                    <button className={ghostCls}>Confirmar correção</button>
                  </form>
                ))}
              </div>
            )}
            <form action={qualifyNow} className="mt-2">{hidden}<button className={buttonCls}>{saved ? "Qualificar de novo" : "Qualificar agora"}</button></form>
          </Card>
          <Card title="O que o cliente escreveu">
            {request?.description && <p className="mb-2 whitespace-pre-wrap break-words text-sm">Site: {request.description}</p>}
            {messages.length === 0 && !request?.description && lead.texts.length === 0 && <Empty>Sem mensagens.</Empty>}
            {!messages.length && !request && lead.texts.map((t, i) => <p key={i} className="whitespace-pre-wrap break-words text-sm">{t}</p>)}
            <ul className="space-y-2">
              {messages.map((m, i) => (
                <li key={i} className="rounded-md bg-stone-100 p-2 text-sm">
                  <p className="text-xs text-stone-600">{date(new Date(m.created_at).toISOString(), workspace.timezone)}
                    {mail.some((c) => c.id === m.conversation_id) && ` · E-mail${m.media?.email_from ? ` de ${m.media.email_from}` : ""}`}</p>
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                </li>
              ))}
            </ul>
            {mail.some((c) => c.status === "needs_human") && (
              <form action={mailHandled} className="mt-2">
                {hidden}
                <p className="mb-2 text-sm text-stone-600">Responda pela sua caixa de e-mail e depois marque como tratada.</p>
                <button className={ghostCls}>Marcar e-mail como tratado</button>
              </form>
            )}
          </Card>
          {saved && (
            <Card title="Resposta sugerida (nada é enviado sozinho)">
              {conversation ? (
                <>
                  <p className="mb-2 whitespace-pre-wrap rounded-md border border-stone-200 p-2 text-sm">{saved.suggested_reply}</p>
                  {conversation.opportunity_id === id
                    ? <Link className={buttonCls} href={`/whatsapp/${conversation.id}?sugestao=1`}>Revisar e enviar na conversa</Link>
                    : <Link className={buttonCls} href={`/whatsapp/${conversation.id}`}>Abrir conversa e ligar a esta oportunidade</Link>}
                </>
              ) : phone ? (
                <WaDraft key={saved.updated_at} target={{ opportunityId: id }} {...(blocked ? { blocked } : { phone })} initial={saved.suggested_reply ?? ""} />
              ) : <p className="whitespace-pre-wrap text-sm">{saved.suggested_reply}</p>}
            </Card>
          )}
          {!responded && since && (
            <form action={registerResponse}>{hidden}<button className={ghostCls}>Já respondi (telefone ou outro canal)</button></form>
          )}
        </div>
        <div className="space-y-4">
          {memory && <Card title="Memória da empresa"><MemoryContext memory={memory} /></Card>}
          <Card title="Qualificação">
            <form action={saveFields} className="space-y-2" key={saved?.updated_at ?? "novo"}>
              {hidden}
              {FIELDS.map(([k, label]) => (
                <Field key={k} label={`${label}${fields[k] ? ` (${fields[k].source})` : ""}`}>
                  <input type="hidden" name={`orig_${k}`} value={fields[k]?.value ?? ""} />
                  <input name={k} type={k === "needed_by" ? "date" : "text"} defaultValue={fields[k]?.value ?? ""} placeholder="não informado" className={inputCls} />
                </Field>
              ))}
              <button className={buttonCls}>Salvar correções</button>
            </form>
          </Card>
          <Card title="Recomendações do catálogo">
            {!rec || (!rec.products.length && !rec.tiers.length) ? <Empty>Sem recomendação: falta produto identificado, ocasião com kit ou item publicado compatível.</Empty> : (
              <div className="space-y-2 text-sm">
                <ul className="space-y-1">
                  {rec.products.map((p) => (
                    <li key={p.productId}>
                      {p.name} · {p.unitPriceCents == null ? "preço não informado" : `${brl(p.unitPriceCents)} por unidade`}
                      {p.leadDays != null ? ` · prazo estimado ${p.leadDays} dias` : " · prazo não informado"}
                      {p.belowMinimum && " · quantidade abaixo do mínimo"}
                      {p.fitsBudget != null && (p.fitsBudget ? " · cabe no orçamento" : " · acima do orçamento")}
                    </li>
                  ))}
                </ul>
                {rec.tiers.map((t) => (
                  <p key={t.tier}><strong>{t.label}</strong> ({t.from === "kit" ? "kit cadastrado" : "por faixa de preço"}): {t.items.map((i) => (i.perKit > 1 ? `${i.perKit}x ${i.name}` : i.name)).join(" + ")}</p>
                ))}
              </div>
            )}
          </Card>
          <Card title="Cotação">
            {quotes?.[0] ? <Link className={buttonCls} href={`/cotacoes/${quotes[0].id}`}>Abrir cotação</Link> : (
              <form action={quoteDraft} className="space-y-2">
                {hidden}
                {rec?.products.map((p) => (
                  <label key={p.productId} className="flex gap-2 text-sm"><input type="checkbox" name="product" value={p.productId} /> {p.name}</label>
                ))}
                <Field label="Quem fatura"><input name="billed_by" required maxLength={160} className={inputCls} /></Field>
                <button className={buttonCls}>Criar rascunho para revisão</button>
              </form>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
