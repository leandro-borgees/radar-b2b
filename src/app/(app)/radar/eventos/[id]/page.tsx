import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { APPROACH_MAX, DEFAULT_APPROACH } from "@/modules/crm/approach";
import { isStale } from "@/modules/radar/deadline";
import { httpUrl } from "@/modules/radar/text";
import { createFromParticipation, saveApproachText, saveEvent } from "../../actions";
import { LIST_LABEL, Tabs } from "../../parts";

const SIZE = 20;
type History = { at: string; role: string; booth: string | null; evidence_url: string | null };

function SafeLink({ url, label }: { url: string | null; label: string }) {
  const safe = httpUrl(url);
  return safe ? <a className="underline" href={safe} target="_blank" rel="noopener noreferrer">{label}</a> : <span>sem link</span>;
}

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ p?: string; q?: string; ok?: string; erro?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { data: e } = await supabase.from("events").select("*").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!e) notFound();
  const page = Math.max(1, Number(query.p) || 1);
  let list = supabase.from("participations")
    .select("id,company_id,role,booth,evidence_url,observed_at,verified_at,history,companies!inner(name)")
    .eq("workspace_id", workspace.id).eq("event_id", id).order("observed_at", { ascending: false }).order("id")
    .range((page - 1) * SIZE, page * SIZE);
  if (query.q) list = list.ilike("companies.name", `%${query.q.replace(/[\\%_]/g, "\\$&")}%`);
  const { data: parts, error } = await list;
  if (error) throw new Error(error.message);
  return (
    <>
      <PageHeader title={`${e.name} · ${e.edition}`} hint={`Verificado em ${date(e.verified_at, workspace.timezone)}`} />
      <Tabs />
      <Flash params={query} />
      <p className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <Badge>{LIST_LABEL[e.list_status]}</Badge>
        {e.date_changed_at && <Badge tone="warn">Data alterada em {date(e.date_changed_at, workspace.timezone)}</Badge>}
        {isStale(e.verified_at) && <Badge tone="warn">Sinal desatualizado</Badge>}
        <SafeLink url={e.url} label="Página do evento" />
      </p>
      <p className="mb-4 text-sm text-stone-600">Ausência de uma empresa na lista não significa que ela não vá participar.</p>
      <div id="abordagem" className="mb-4">
        <Card title="Mensagem de abordagem">
          <form action={saveApproachText} className="space-y-3">
            <input type="hidden" name="id" value={e.id} />
            <Field label="Texto usado na fila de contato para esta feira">
              <textarea className={inputCls} name="approach_text" rows={5} maxLength={APPROACH_MAX}
                defaultValue={e.approach_text ?? ""} placeholder={DEFAULT_APPROACH} />
            </Field>
            <p className="text-sm text-stone-600">Use {"{empresa}"}, {"{feira}"} e {"{minha_empresa}"}. Deixe em branco para usar o texto padrão: {DEFAULT_APPROACH}</p>
            <button className={buttonCls}>Salvar mensagem</button>
          </form>
        </Card>
      </div>
      <Card title="Empresas">
        <form className="mb-3 flex gap-2">
          <input className={inputCls} name="q" defaultValue={query.q} placeholder="Buscar empresa" aria-label="Buscar empresa" />
          <button className={ghostCls}>Buscar</button>
        </form>
        {!parts.length ? <Empty>Nenhuma participação registrada.</Empty> : (
          <ul className="divide-y divide-stone-100">
            {parts.slice(0, SIZE).map((p) => {
              const history = p.history as History[];
              return (
                <li key={p.id} className="py-3 text-sm">
                  <p className="font-medium">{(p.companies as unknown as { name: string }).name}</p>
                  <p className="text-stone-600">{p.role} · estande {p.booth ?? "não informado"} · <SafeLink url={p.evidence_url} label="evidência" /> · observado {date(p.observed_at, workspace.timezone)} · verificado {date(p.verified_at, workspace.timezone)}</p>
                  {history.length > 0 && (
                    <details className="mt-1">
                      <summary>Histórico ({history.length})</summary>
                      <ul>{history.map((h) => <li key={h.at}>até {date(h.at, workspace.timezone)}: {h.role}, estande {h.booth ?? "—"}, <SafeLink url={h.evidence_url} label="evidência anterior" /></li>)}</ul>
                    </details>
                  )}
                  <form action={createFromParticipation} className="mt-2">
                    <input type="hidden" name="event_id" value={e.id} />
                    <input type="hidden" name="company_id" value={p.company_id} />
                    <button className={ghostCls}>Salvar oportunidade</button>
                  </form>
                </li>
              );
            })}
          </ul>
        )}
        <Pagination page={page} hasNext={parts.length > SIZE} base={`/radar/eventos/${id}?${new URLSearchParams({ q: query.q ?? "" })}`} />
      </Card>
      <div className="mt-4">
        <Card title="Editar evento">
          <form action={saveEvent} className="grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="id" value={e.id} />
            {([["name", "Nome", "text"], ["organizer", "Organizador", "text"], ["city", "Cidade", "text"], ["state", "UF", "text"], ["segment", "Segmento", "text"],
              ["starts_on", "Início", "date"], ["ends_on", "Fim", "date"], ["url", "Link", "url"], ["published_at", "Publicado em", "date"]] as const)
              .map(([name, label, type]) => <Field key={name} label={label}><input className={inputCls} type={type} name={name} defaultValue={e[name] ?? ""} /></Field>)}
            <Field label="Status da lista">
              <select className={inputCls} name="list_status" defaultValue={e.list_status}>
                {Object.entries(LIST_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <button className={buttonCls + " self-end"}>Salvar e marcar como verificado</button>
          </form>
        </Card>
      </div>
    </>
  );
}
