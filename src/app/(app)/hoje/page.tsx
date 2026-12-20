import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { isProtected } from "@/modules/crm/service";
import { SIGNAL_LABEL, type Signal } from "@/modules/crm/types";
import { addDays, adequacy, isStale } from "@/modules/radar/deadline";
import { httpUrl } from "@/modules/radar/text";
import { saveDraft, savePlan } from "./actions";

const SIZE = 10;
const QUALITY = { low: "baixa", medium: "média", high: "alta" } as const;
type Row = {
  id: string; company_id: string; event_id: string; owner_id: string | null; signal: Signal; signal_reason: string;
  signal_quality: keyof typeof QUALITY; desired_delivery: string | null; approach_by: string | null; next_action: string | null; needs_triage: boolean;
  companies: { name: string }; funnel_stages: { name: string };
  events: { name: string; starts_on: string | null; verified_at: string | null };
};

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; meus?: string; p?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const page = Math.max(1, Number(params.p) || 1);
  const now = today(workspace.timezone);
  let query = supabase.from("opportunities")
    .select("id,company_id,event_id,owner_id,signal,signal_reason,signal_quality,desired_delivery,approach_by,next_action,needs_triage,companies!inner(name),funnel_stages!inner(name,kind),events!inner(name,starts_on,ends_on,verified_at)")
    .eq("workspace_id", workspace.id).eq("funnel_stages.kind", "open")
    .or(`approach_by.is.null,approach_by.lte.${addDays(now, 7)}`)
    // Eventos já encerrados saem da lista.
    .or(`ends_on.gte.${now},and(ends_on.is.null,starts_on.gte.${now}),and(ends_on.is.null,starts_on.is.null)`, { referencedTable: "events" })
    .order("approach_by", { ascending: true, nullsFirst: false }).order("id").range((page - 1) * SIZE, page * SIZE);
  if (params.q) query = query.ilike("title", `%${params.q.replace(/[\\%_]/g, "\\$&")}%`);
  if (params.meus) query = query.eq("owner_id", user.id);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const rows = (data as unknown as Row[]).slice(0, SIZE);
  // Sem linhas, as consultas com .in() vazio não são necessárias.
  const none = Promise.resolve({ data: [], error: null });
  const [parts, drafts, blocked] = await Promise.all([
    !rows.length ? none : supabase.from("participations").select("company_id,event_id,evidence_url,verified_at").eq("workspace_id", workspace.id)
      .in("company_id", rows.map((r) => r.company_id)).in("event_id", rows.map((r) => r.event_id)),
    !rows.length ? none : supabase.from("activities").select("opportunity_id,body").eq("workspace_id", workspace.id).eq("kind", "draft")
      .in("opportunity_id", rows.map((r) => r.id)).order("occurred_at", { ascending: false }),
    Promise.all(rows.map(async (r) => !r.needs_triage && (await isProtected(supabase, workspace.id, r.company_id)))),
  ]);
  if (parts.error || drafts.error) throw new Error((parts.error ?? drafts.error)!.message);

  return (
    <>
      <PageHeader title="Quem abordar esta semana" hint="Prazos em dias corridos, pelas regras comerciais. Nada é enviado por aqui." />
      <Flash params={params} />
      <form className="mb-4 flex flex-wrap items-center gap-2">
        <input className={inputCls + " sm:max-w-xs"} name="q" defaultValue={params.q} placeholder="Buscar empresa ou evento" aria-label="Buscar" />
        <label className="flex gap-1 text-sm"><input type="checkbox" name="meus" value="1" defaultChecked={Boolean(params.meus)} /> Só as minhas</label>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!rows.length ? <Empty>Nada para abordar nesta semana. <Link className="underline" href="/radar">Abrir o radar</Link></Empty> : (
        <div className="space-y-3">
          {rows.map((r, i) => {
            const part = parts.data.find((p) => p.company_id === r.company_id && p.event_id === r.event_id);
            const verified = part?.verified_at ?? r.events.verified_at;
            const evidence = httpUrl(part?.evidence_url);
            const fit = adequacy(r.approach_by, now);
            const draft = drafts.data.find((d) => d.opportunity_id === r.id)?.body
              ?? `Olá! Vi que a ${r.companies.name} aparece ligada ao evento ${r.events.name}. Podemos ajudar com brindes para a ocasião? Se fizer sentido, envio algumas opções.`;
            return (
              <Card key={r.id} title={r.companies.name}>
                <p className="text-sm"><Link className="underline" href={`/radar/eventos/${r.event_id}`}>{r.events.name}</Link> · {date(r.events.starts_on)}</p>
                <p className="my-2 flex flex-wrap gap-1">
                  <Badge tone={fit.tone}>{fit.label}</Badge>
                  <Badge>Sinal de qualidade {QUALITY[r.signal_quality]}</Badge>
                  {isStale(verified) && <Badge tone="warn">Sinal desatualizado</Badge>}
                </p>
                <dl className="grid gap-x-4 text-sm sm:grid-cols-2">
                  <div>Evidência: {evidence ? <a className="underline" href={evidence} target="_blank" rel="noopener noreferrer">abrir fonte</a> : "sem link"}</div>
                  <div>Última verificação: {date(verified, workspace.timezone)}</div>
                  <div>Estágio: {r.funnel_stages.name}</div>
                  <div>Prazo útil (abordar até): {date(r.approach_by)}</div>
                  <div>Responsável: {r.owner_id === user.id ? "Você" : r.owner_id ? "Outro membro da equipe" : "Sem responsável"}</div>
                  <div>Próxima ação: {r.next_action ?? "definir"}</div>
                </dl>
                <p className="mt-1 break-words text-sm text-stone-600">Motivo ({SIGNAL_LABEL[r.signal]}): {r.signal_reason}</p>
                {blocked[i] ? <p className="mt-2 text-sm text-amber-900">Conta protegida: não faça prospecção. Fale com a gestão comercial.</p> : (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-sm font-medium">Planejar e rascunhar</summary>
                    <form action={savePlan} className="mt-2 grid gap-2 sm:grid-cols-2">
                      <input type="hidden" name="id" value={r.id} />
                      <Field label="Próxima ação"><input className={inputCls} name="next_action" defaultValue={r.next_action ?? ""} /></Field>
                      <Field label="Entrega desejada"><input className={inputCls} type="date" name="desired_delivery" defaultValue={r.desired_delivery ?? ""} /></Field>
                      <label className="flex gap-2 text-sm"><input type="checkbox" name="assume" /> Assumir como responsável</label>
                      <button className={ghostCls}>Salvar plano</button>
                    </form>
                    <form action={saveDraft} className="mt-3 space-y-2">
                      <input type="hidden" name="id" value={r.id} />
                      <Field label="Rascunho (copie e envie pelo canal adequado)"><textarea className={inputCls} rows={4} name="body" defaultValue={draft} /></Field>
                      <button className={buttonCls}>Salvar rascunho</button>
                    </form>
                  </details>
                )}
              </Card>
            );
          })}
        </div>
      )}
      <Pagination page={page} hasNext={(data?.length ?? 0) > SIZE} base={`/hoje?${new URLSearchParams({ q: params.q ?? "", meus: params.meus ?? "" })}`} />
    </>
  );
}
