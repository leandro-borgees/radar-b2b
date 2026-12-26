import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { CATEGORIES, CONFIDENCE, replyOptions, SENTIMENT, SOURCES, STATUS, URGENCY } from "@/modules/reputation/rules";
import { loadFeedback, loadReplies, REPLY_STATUS, testimonialOf } from "@/modules/reputation/service";
import { deliveriesFor, DELIVERY_STATE } from "@/modules/marketing/deliveries";
import { liveReplies } from "@/modules/reputation/google-reviews";
import { apiReplyAction, approveAction, checkReplyAction, classifyAction, endReplyAction, publishedAction, removeAction, replyAction, resolveAction, revokeTestimonialAction, taskAction, testimonialAction } from "../actions";

const ROLES = ["owner", "commercial_manager", "sales"] as const;

export default async function FeedbackPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { id } = await params;
  const { supabase, workspace, role } = await requireContext(ROLES);
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const f = await loadFeedback(supabase, workspace.id, id);
  if (!f) notFound();
  const replies = await loadReplies(supabase, workspace.id, id);
  const testimonial = await testimonialOf(supabase, workspace.id, id);
  const approver = role !== "sales";
  const api = await deliveriesFor(supabase, workspace.id, "reply_id", replies.map((r) => r.id));
  const open = f.status === "new" || f.status === "in_progress";
  const hidden = <input type="hidden" name="id" value={id} />;
  const select = (name: string, label: string, options: Record<string, string>, value: string) => (
    <Field label={label}><select name={name} defaultValue={value} className={inputCls}>{Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
  );
  return (
    <>
      <PageHeader title="Feedback" hint={`${SOURCES[f.source]} · ${date(String(f.received_on).slice(0, 10))}`}><Link className={ghostCls} href="/carteira/feedback">Voltar</Link></PageHeader>
      <Flash params={await searchParams} />
      <p className="mb-3 flex flex-wrap gap-2">
        <Badge>{STATUS[f.status]}</Badge>
        {f.classified_by === "rules" ? <Badge tone="warn">Inferência por regras, confiança {CONFIDENCE[f.confidence]}</Badge> : <Badge>Classificado por uma pessoa</Badge>}
        {f.rating && <Badge>Nota {f.rating}</Badge>}
      </p>
      <Card title={f.author_label ?? "Autor não informado"}>
        <p className="whitespace-pre-wrap text-sm">{f.body}</p>
        <p className="mt-2 text-sm text-stone-600">
          {f.contact_id ? "Contato vinculado." : "Sem contato vinculado."}{" "}
          {f.opportunity_id ? <Link className="underline" href={`/funil/${f.opportunity_id}`}>Ver pedido</Link> : "Sem pedido vinculado."}
        </p>
      </Card>
      {f.status !== "removed" && (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Card title="Classificação">
            <form action={classifyAction} className="grid gap-2">{hidden}
              {select("category", "Categoria", CATEGORIES, f.category)}
              {select("sentiment", "Sentimento", SENTIMENT, f.sentiment)}
              {select("urgency", "Urgência", URGENCY, f.urgency)}
              <button className={ghostCls}>Corrigir</button>
            </form>
          </Card>
          <Card title="Resolução">
            {f.due_at && <p className="text-sm">Prazo: {new Date(f.due_at).toLocaleString("pt-BR", { timeZone: workspace.timezone })}</p>}
            {open ? (
              <>
                <form action={taskAction} className="mb-3 flex flex-wrap items-center gap-2">{hidden}
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="mine" defaultChecked /> Sou o responsável</label>
                  <button className={ghostCls}>{f.task_id ? "Atualizar responsável" : "Abrir tarefa"}</button>
                </form>
                <form action={resolveAction} className="grid gap-2">{hidden}
                  <Field label="O que foi feito"><textarea name="note" required minLength={3} rows={2} className={inputCls} /></Field>
                  <Field label="Lição para a operação (opcional)"><textarea name="lesson" rows={2} className={inputCls} /></Field>
                  <button className={buttonCls}>Resolver</button>
                </form>
              </>
            ) : <p className="text-sm">{f.resolution_note}{f.lesson ? ` · Lição: ${f.lesson}` : ""}</p>}
          </Card>
          <Card title="Resposta pública">
            <p className="mb-2 text-sm text-stone-600">Aprove, copie, publique na sua conta e registre aqui. Avaliações lidas pela API do Google também podem ser respondidas por ela, com autorização própria.</p>
            {replies.map((r) => (
              <div key={r.id} className="mb-3 grid gap-2 border-b pb-3">
                <Badge>{api.rows.some((d) => d.reply_id === r.id && d.state === "published") ? "Publicada" : REPLY_STATUS[r.status]}</Badge>
                {r.status === "draft" || r.status === "approved" ? (
                  <form action={replyAction} className="grid gap-2">{hidden}<input type="hidden" name="reply_id" value={r.id} />
                    <textarea aria-label="Texto da resposta" name="body" defaultValue={r.body} rows={4} maxLength={2000} className={inputCls} />
                    <button className={ghostCls}>Salvar alteração (exige nova aprovação)</button>
                  </form>
                ) : <p className="whitespace-pre-wrap text-sm">{r.body}</p>}
                {r.status === "draft" && approver && <form action={approveAction}>{hidden}<input type="hidden" name="reply_id" value={r.id} /><button className={buttonCls}>Aprovar</button></form>}
                {r.status === "approved" && approver && (
                  <form action={publishedAction} className="flex flex-wrap gap-2">{hidden}<input type="hidden" name="reply_id" value={r.id} />
                    <input aria-label="Endereço da resposta publicada" name="url" type="url" placeholder="https://… (se houver)" className={inputCls} />
                    <button className={ghostCls}>Registrar publicação manual</button>
                  </form>
                )}
                {api.rows.filter((d) => d.reply_id === r.id).slice(-1).map((d) => (
                  <div key={d.id} className="grid gap-1 text-sm">
                    <p><Badge tone={d.state === "published" ? "good" : d.state === "failed" || d.state === "rejected" || d.state === "uncertain" ? "bad" : "warn"}>{DELIVERY_STATE[d.state]}</Badge>{d.error ? ` ${d.error}` : ""}</p>
                    {approver && (
                      <div className="flex flex-wrap gap-2">
                        {(d.state === "uncertain" || d.state === "pending_review") && <form action={checkReplyAction}>{hidden}<input type="hidden" name="delivery_id" value={d.id} /><button className={ghostCls}>Conferir no Google</button></form>}
                        {(d.state === "approved" || d.state === "uncertain") && <form action={endReplyAction}>{hidden}<input type="hidden" name="delivery_id" value={d.id} /><button className={ghostCls}>{d.state === "approved" ? "Retirar autorização" : "Conferi: não foi publicada"}</button></form>}
                      </div>
                    )}
                  </div>
                ))}
                {r.status === "approved" && approver && f.source === "google_business" && api.available && liveReplies() && (
                  <form action={apiReplyAction}>{hidden}<input type="hidden" name="reply_id" value={r.id} /><button className={buttonCls}>Autorizar envio pela API do Google</button></form>
                )}
                {r.published_url && <a className="text-sm underline" href={r.published_url} rel="noreferrer noopener" target="_blank">Ver publicação informada</a>}
              </div>
            ))}
            <p className="text-sm font-medium">Opções de partida</p>
            {replyOptions(f, workspace.name).map((o) => (
              <form key={o} action={replyAction} className="mt-2 grid gap-1">{hidden}<input type="hidden" name="body" value={o} />
                <p className="text-sm">{o}</p><div><button className={ghostCls}>Usar como rascunho</button></div>
              </form>
            ))}
          </Card>
          <Card title="Depoimento e privacidade">
            {!testimonial ? <p className="text-sm">Depoimentos no site indisponíveis: aplique a migração 0057.</p> : testimonial.row ? (
              <form action={revokeTestimonialAction} className="grid gap-2 text-sm">{hidden}
                <p><Badge tone="good">Liberado para o site</Badge> “{testimonial.row.quote}” {testimonial.row.display_name && `· ${testimonial.row.display_name}`}</p>
                <p className="text-stone-600">Consentimento: {testimonial.row.consent_note}</p>
                <div><button className={ghostCls}>Revogar consentimento (sai do site)</button></div>
              </form>
            ) : approver ? (
              <form action={testimonialAction} className="grid gap-2">{hidden}
                <Field label="Trecho literal que pode aparecer no site"><textarea name="quote" rows={3} required maxLength={600} className={inputCls} /></Field>
                <Field label="Nome como o cliente autorizou (vazio = sem nome)"><input name="name" maxLength={80} className={inputCls} /></Field>
                <Field label="Consentimento: quem autorizou, quando e como"><input name="consent" required maxLength={500} defaultValue={f.testimonial_consent_note ?? ""} className={inputCls} /></Field>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="confirmed" required /> O cliente autorizou expressamente o uso público no site</label>
                <div><button className={ghostCls}>Liberar para o site</button></div>
              </form>
            ) : <p className="text-sm">Só o proprietário ou o gestor liberam depoimento.</p>}
            {approver && (
              <form action={removeAction} className="mt-3 grid gap-2">{hidden}
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="confirm" required /> Apagar o texto e o autor (revogação)</label>
                <div><button className={ghostCls}>Apagar conteúdo</button></div>
              </form>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
