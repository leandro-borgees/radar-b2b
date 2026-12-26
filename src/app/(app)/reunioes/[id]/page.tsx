import Link from "next/link";
import { notFound } from "next/navigation";
import { DirectUploadForm } from "@/components/direct-upload-form";
import { Badge, buttonCls, Card, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { commercialMembers } from "@/modules/crm/server";
import { loadConfirmed, quotePath } from "@/modules/meetings/confirmed";
import { FACT_KINDS } from "@/modules/meetings/extract";
import { BASIS, followUp, getMeeting, ORIGIN } from "@/modules/meetings/service";
import { estimateTranscription, transcriptionConfig } from "@/modules/meetings/transcribe";
import { flatten } from "@/modules/meetings/transcript";
import { apply, deleteMeeting, draftQuote, finalize, prepare, relink, requestTranscription, revokeMeeting, runExtraction, saveTranscript } from "../actions";
import { STATUS } from "../status";

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  // Leitura sob RLS; o que muda passa pelas ações.
  const m = await getMeeting(supabase, workspace.id, id);
  if (!m) notFound();
  const [opp, products, companies, opportunities] = await Promise.all([
    m.opportunity_id ? supabase.from("opportunities").select("title,desired_delivery,next_action").eq("workspace_id", workspace.id).eq("id", m.opportunity_id).maybeSingle() : null,
    supabase.from("products").select("id,name").eq("workspace_id", workspace.id).eq("available", true).order("name").limit(500),
    supabase.from("companies").select("id,name").eq("workspace_id", workspace.id).order("name").limit(500),
    supabase.from("opportunities").select("id,title").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(500),
  ]);
  // RLS: a agenda só é visível a proprietário e gerente; sem o vínculo (ou sem a 0049) nada aparece.
  const eventId = (m as { connector_item_id?: string | null }).connector_item_id;
  const event = eventId ? (await supabase.from("connector_items").select("title,occurred_at,removed_at,data")
    .eq("workspace_id", workspace.id).eq("id", eventId).maybeSingle()).data : null;
  const confirmed = m.opportunity_id ? await loadConfirmed(supabase, workspace.id, m.opportunity_id) : null;
  const productName = (id?: string | null) => products.data?.find((p) => p.id === id)?.name;
  const estimate = estimateTranscription(m.audio_seconds, process.env);
  const hidden = <input type="hidden" name="id" value={m.id} />;
  const team = m.facts.length ? await commercialMembers(workspace.id) : [];
  const open = m.status !== "revoked";
  const approved = m.facts.filter((f) => f.status === "approved");
  const draft = followUp(m);
  const configured = transcriptionConfig(process.env);
  return (
    <>
      <PageHeader title={m.title} hint={`${STATUS[m.status]} · ${BASIS[m.consent_basis]}`}>
        <Link className={ghostCls} href="/reunioes">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <p className="mb-4 text-sm text-stone-600">Finalidade: {m.purpose}. Participantes: {m.participants ?? "não informados"}. Guardar até {date(`${m.retention_until}T12:00:00Z`, workspace.timezone)}.
        {m.consent_note ? ` Registro: ${m.consent_note}.` : ""}
        {event ? ` Evento da agenda: ${event.title}, ${date((event.data as { start?: string }).start?.length === 10 ? (event.data as { start: string }).start : event.occurred_at, workspace.timezone)}${event.removed_at ? " (cancelado ou sem acesso)" : ""}.` : ""}</p>
      {m.error && <p role="alert" className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-900">{m.error}</p>}

      {open && !m.quote_id && (
        <details className="mb-4 text-sm"><summary className="cursor-pointer underline">Trocar empresa ou oportunidade</summary>
          <form action={relink} key={`${m.company_id}-${m.opportunity_id}`} className="mt-2 grid gap-2 sm:grid-cols-2">{hidden}
            <label>Empresa<select className={inputCls} name="company_id" defaultValue="">
              <option value="">A da oportunidade (ou manter a atual)</option><option value="none">Sem empresa</option>
              {companies.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <label>Oportunidade<select className={inputCls} name="opportunity_id" defaultValue={m.opportunity_id ?? ""}>
              <option value="">Sem oportunidade</option>{opportunities.data?.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label>
            <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" className="size-6" name="confirm" required />Confirmo a troca do vínculo desta reunião</label>
            <button className={ghostCls}>Trocar vínculo</button>
          </form>
        </details>
      )}

      {open && m.source === "audio" && !m.segments.length && (
        <div className="mb-4"><Card title="Áudio">
          {!configured && <p className="mb-2 text-sm text-amber-900">Transcrição automática não configurada. Cole abaixo uma transcrição que você já tenha; ela fica marcada como importada.</p>}
          {m.audio_path ? (
            <form action={requestTranscription}>{hidden}<p className="mb-2 text-sm">Áudio guardado. A transcrição usa um serviço pago do provedor.
              Duração: {estimate.seconds ? `${Math.floor(estimate.seconds / 60)} min ${estimate.seconds % 60} s` : "não informada"}.
              Custo estimado: {estimate.cents === null ? "não informado" : `${brl(estimate.cents)} (pela tarifa configurada)`}.</p>
              <button className={buttonCls} disabled={!configured || m.status === "transcribing"}>Transcrever</button></form>
          ) : (
            <DirectUploadForm prepare={prepare} finalize={finalize} hidden={{ id: m.id }} accept="audio/*" button="Enviar áudio"
              label="Áudio da reunião (até 25 MB)" className="flex flex-wrap gap-2" buttonClassName={ghostCls} />
          )}
        </Card></div>
      )}

      {open && (
        <div className="mb-4"><Card title={m.transcript_origin ? ORIGIN[m.transcript_origin] : "Transcrição"}>
          {!!m.segments.length && (
            <ol className="mb-3 max-h-80 space-y-1 overflow-auto text-sm">
              {m.segments.map((s, i) => (
                <li key={i} id={`t${i}`}>{s.at && <span className="text-stone-500">[{s.at}] </span>}
                  {s.speaker && <strong>{s.speaker}: </strong>}{s.text} {s.unclear && <Badge tone="warn">trecho incerto</Badge>}</li>
              ))}
            </ol>
          )}
          {m.status !== "applied" && (
            <details open={!m.segments.length}><summary className="cursor-pointer text-sm underline">{m.segments.length ? "Corrigir transcrição" : "Colar transcrição"}</summary>
              <form action={saveTranscript} className="mt-2">{hidden}
                <textarea className={inputCls} name="transcript" rows={8} required defaultValue={flatten(m.segments)} aria-label="Transcrição" />
                <button className={`${ghostCls} mt-2`}>Salvar transcrição</button></form>
            </details>
          )}
          {!!m.segments.length && m.status !== "applied" && (
            <form action={runExtraction} className="mt-3">{hidden}<button className={buttonCls}>Separar fatos para revisão</button></form>
          )}
        </Card></div>
      )}

      {open && !!m.facts.length && (
        <div className="mb-4"><Card title={`Revisão (${m.facts_source === "ai" ? "sugerida por IA" : "regras simples"})`}>
          {opp?.data && <p className="mb-2 text-sm">Hoje em “{opp.data.title}”: entrega desejada {opp.data.desired_delivery ?? "não informada"}; próximo passo: {opp.data.next_action ?? "não informado"}.</p>}
          <form action={apply} className="space-y-3">{hidden}
            {m.facts.map((f) => (
              <fieldset key={f.id} className="border-b border-stone-200 pb-2 text-sm" disabled={f.applied}>
                <input type="hidden" name="fact" value={f.id} />
                <p className="text-stone-600"><a className="underline" href={`#t${f.segment}`}>{f.at ?? `trecho ${f.segment + 1}`}</a>
                  {f.speaker ? ` · ${f.speaker}` : ""}: “{f.quote}” {f.uncertain && <Badge tone="warn">conferir: trecho incerto</Badge>}
                  {f.applied && <Badge tone="good">aplicado</Badge>}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1"><input type="checkbox" className="size-6" name={`ok_${f.id}`} defaultChecked={f.status === "approved"} />Aprovar</label>
                  <select className={inputCls} name={`kind_${f.id}`} defaultValue={f.kind} aria-label="Tipo">
                    {Object.entries(FACT_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                  <input className={`${inputCls} min-w-60 flex-1`} name={`text_${f.id}`} defaultValue={f.text} aria-label="Fato" maxLength={300} />
                  <label className="flex items-center gap-1"><input type="checkbox" className="size-6" name={`task_${f.id}`} />Criar tarefa</label>
                  <input className={inputCls} name={`resp_${f.id}`} defaultValue={f.responsible ?? ""} maxLength={80} aria-label="Responsável citado" placeholder="Responsável citado" />
                  <select className={inputCls} name={`who_${f.id}`} defaultValue="" aria-label="Responsável pela tarefa">
                    <option value="">Tarefa sem responsável</option>{team.map((t) => <option key={t.userId} value={t.userId}>{t.email}</option>)}</select>
                </div>
              </fieldset>
            ))}
            {opp?.data && <div className="grid gap-2 text-sm sm:grid-cols-2">
              <label>Usar como entrega desejada
                <select className={inputCls} name="delivery_fact"><option value="">Não alterar</option>
                  {m.facts.filter((f) => f.date).map((f) => <option key={f.id} value={f.id}>{f.date}: {f.quote.slice(0, 60)}</option>)}</select></label>
              <label>Usar como próximo passo
                <select className={inputCls} name="next_fact"><option value="">Não alterar</option>
                  {m.facts.map((f) => <option key={f.id} value={f.id}>{f.text.slice(0, 80)}</option>)}</select></label>
            </div>}
            {opp?.data && confirmed && <fieldset className="grid gap-2 border-t border-stone-200 pt-2 text-sm sm:grid-cols-3">
              <legend className="font-medium">Confirmado por você para a cotação (em branco não altera)</legend>
              <label>Quantidade
                <input className={inputCls} type="number" min={1} name="confirmed_quantity" list="said-quantity" placeholder={confirmed.quantity?.toString() ?? "não informado"} />
                <datalist id="said-quantity">{m.facts.filter((f) => f.quantity).map((f) => <option key={f.id} value={f.quantity!}>{f.quote.slice(0, 60)}</option>)}</datalist></label>
              <label>Orçamento total do cliente (R$)
                <input className={inputCls} inputMode="decimal" name="confirmed_budget" list="said-budget" placeholder={confirmed.budgetCents ? brl(confirmed.budgetCents) : "não informado"} />
                <datalist id="said-budget">{m.facts.filter((f) => f.cents).map((f) => <option key={f.id} value={(f.cents! / 100).toFixed(2).replace(".", ",")}>{f.quote.slice(0, 60)}</option>)}</datalist></label>
              <label>Produto do catálogo
                <select className={inputCls} name="confirmed_product"><option value="">{productName(confirmed.productId) ? `Manter: ${productName(confirmed.productId)}` : "Não informado"}</option>
                  {products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            </fieldset>}
            <button className={buttonCls}>Aplicar o que foi aprovado</button>
          </form>
        </Card></div>
      )}

      {open && !!draft && (
        <div className="mb-4"><Card title="Rascunho de follow-up (o Radar não envia)">
          <textarea className={inputCls} rows={8} readOnly value={draft} aria-label="Rascunho de follow-up" /></Card></div>
      )}

      {open && m.status === "applied" && m.opportunity_id && (
        <div className="mb-4"><Card title="Proposta em rascunho">
          {m.quote_id ? <Link className="underline" href={`/cotacoes/${m.quote_id}`}>Abrir a proposta</Link> : (
            <form action={draftQuote} className="grid gap-2 text-sm sm:grid-cols-2">{hidden}
              {confirmed && <p className="sm:col-span-2">Orçamento confirmado: {confirmed.budgetCents ? brl(confirmed.budgetCents) : "não informado"}.{" "}
                <Link className="underline" href={quotePath(m.opportunity_id!, confirmed)}>Comparar opções em cotações</Link></p>}
              <label>Produto<select className={inputCls} name="product_id" required defaultValue={confirmed?.productId ?? ""}>
                <option value="">Escolha</option>{products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
              <label>Quantidade<input className={inputCls} type="number" name="quantity" min={1} required defaultValue={confirmed?.quantity ?? approved.find((f) => f.quantity)?.quantity ?? ""} /></label>
              <label>Quem fatura<input className={inputCls} name="billed_by" required /></label>
              <label>Precisa até<input className={inputCls} type="date" name="needed_by" defaultValue={confirmed?.neededBy ?? approved.find((f) => f.date)?.date ?? ""} /></label>
              <button className={buttonCls}>Criar rascunho</button>
            </form>
          )}
        </Card></div>
      )}

      <div className="flex flex-wrap gap-2">
        {open && <a className={ghostCls} href={`/reunioes/${m.id}/exportar`}>Exportar</a>}
        {open && <form action={revokeMeeting}>{hidden}<button className={ghostCls}>Revogar autorização e apagar conteúdo</button></form>}
        <form action={deleteMeeting}>{hidden}<button className={ghostCls}>Excluir reunião</button></form>
      </div>
    </>
  );
}
