import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { PAGE_SIZE, pageNumber, searchTerm } from "@/modules/crm/util";
import { changes, changeText, OBSERVATION_KINDS, OBSERVATION_LABEL, recommendations, type Observation, type ObservationKind } from "@/modules/intel/competitors";
import { addCompetitor, addObservation, removeObservation, toggleCompetitor } from "./actions";

type Competitor = { id: string; name: string; site_url: string | null; notes: string | null; active: boolean };
type Row = Observation & { id: string; title: string; source_url: string; note: string | null };
type Params = { concorrente?: string; tipo?: string; q?: string; p?: string; ok?: string; erro?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext([...COMMERCIAL, "media"]);
  const manager = role === "owner" || role === "commercial_manager";
  const writer = role !== "media";
  const tz = workspace.timezone, day = today(tz), page = pageNumber(params.p);

  const list = await supabase.from("competitors").select("id,name,site_url,notes,active")
    .eq("workspace_id", workspace.id).order("name").limit(200);
  if (list.error) throw new Error(list.error.message);
  const competitors = list.data as Competitor[];
  const chosen = competitors.find((c) => c.id === params.concorrente);
  const kind = OBSERVATION_KINDS.find((k) => k === params.tipo);
  const term = searchTerm(params.q);

  let query = supabase.from("competitor_observations")
    .select("id,competitor_id,kind,title,price_cents,source_url,note,observed_at").eq("workspace_id", workspace.id);
  if (chosen) query = query.eq("competitor_id", chosen.id);
  if (kind) query = query.eq("kind", kind);
  if (term) query = query.ilike("title", `%${term}%`);
  const [found, recent] = await Promise.all([
    query.order("observed_at", { ascending: false }).order("id").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    supabase.from("competitor_observations").select("id,competitor_id,kind,title,price_cents,source_url,observed_at")
      .eq("workspace_id", workspace.id).order("observed_at", { ascending: false }).limit(500),
  ]);
  if (found.error || recent.error) throw new Error((found.error ?? recent.error)!.message);
  const rows = found.data as Row[];
  const active = new Set(competitors.filter((c) => c.active).map((c) => c.id));
  const watched = (recent.data as Observation[]).filter((o) => active.has(o.competitor_id));
  const advice = recommendations(watched, day);
  const history = changes(watched).slice(0, 15);
  const name = new Map(competitors.map((c) => [c.id, c.name]));
  const base = `/concorrencia?${new URLSearchParams(Object.entries({ concorrente: chosen?.id, tipo: kind, q: params.q })
    .filter((e): e is [string, string] => Boolean(e[1])))}`;

  const source = (o: Observation) => (
    <a key={o.id} className="underline" href={o.source_url} target="_blank" rel="noreferrer">
      {name.get(o.competitor_id) ?? "Concorrente"}, {date(o.observed_at, tz)}
    </a>
  );

  return (
    <>
      <PageHeader title="Concorrência" hint="Só informação pública, com fonte e data">
        {writer && <Link className={ghostCls} href="/concorrencia/coleta">Coleta assistida e resumo</Link>}
      </PageHeader>
      <Flash params={params} />
      {advice.length > 0 && (
        <div className="mb-4">
          <Card title="Recomendações (geradas por regras a partir das observações)">
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {advice.map((a) => (
                <li key={a.text}>
                  {a.text}
                  <span className="flex flex-wrap gap-2 text-xs text-stone-600">Base: {a.basis.slice(0, 4).map(source)}{a.basis.length > 4 && ` e mais ${a.basis.length - 4}`}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
      {history.length > 0 && (
        <div className="mb-4">
          <Card title="Mudanças no histórico (mesmo concorrente, tipo e título)">
            <ul className="space-y-1 text-sm">
              {history.map((c) => (
                <li key={c.after.id}>{changeText(c)} <span className="text-xs text-stone-600">{c.before && <>{source(c.before)} · </>}{source(c.after)}</span></li>
              ))}
            </ul>
          </Card>
        </div>
      )}
      <form className="mb-4 grid gap-2 sm:grid-cols-4">
        <select className={inputCls} name="concorrente" defaultValue={chosen?.id ?? ""} aria-label="Concorrente">
          <option value="">Todos os concorrentes</option>
          {competitors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select className={inputCls} name="tipo" defaultValue={kind ?? ""} aria-label="Tipo de observação">
          <option value="">Todos os tipos</option>
          {OBSERVATION_KINDS.map((k) => <option key={k} value={k}>{OBSERVATION_LABEL[k]}</option>)}
        </select>
        <input className={inputCls} name="q" defaultValue={params.q} aria-label="Buscar no título" placeholder="Buscar" />
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!rows.length ? <Empty>Nenhuma observação registrada com esses filtros.</Empty> : (
        <ul className="space-y-2">
          {rows.slice(0, PAGE_SIZE).map((o) => (
            <li key={o.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">{name.get(o.competitor_id) ?? "Concorrente"}</p>
                <Badge>{OBSERVATION_LABEL[o.kind as ObservationKind]}</Badge>
              </div>
              <p>{o.title}</p>
              <p>Preço publicado: {o.price_cents === null ? "não informado" : brl(o.price_cents)}</p>
              {o.note && <p className="text-stone-600">{o.note}</p>}
              <p className="text-stone-600">
                Observado em {date(o.observed_at, tz)} · <a className="underline" href={o.source_url} target="_blank" rel="noreferrer">fonte</a>
              </p>
              {writer && <form action={removeObservation} className="mt-1"><input type="hidden" name="id" value={o.id} /><button className={ghostCls}>Excluir</button></form>}
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} hasNext={rows.length > PAGE_SIZE} base={base} />

      <div className="mt-6 space-y-4">
        {writer && competitors.length > 0 && (
          <Card title="Nova observação">
            <form action={addObservation} className="grid gap-3 sm:grid-cols-2">
              <Field label="Concorrente">
                <select className={inputCls} name="competitor_id" required defaultValue={chosen?.id ?? ""}>
                  <option value="" disabled>Escolha</option>
                  {competitors.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="Tipo">
                <select className={inputCls} name="kind" required>
                  {OBSERVATION_KINDS.map((k) => <option key={k} value={k}>{OBSERVATION_LABEL[k]}</option>)}
                </select>
              </Field>
              <Field label="O que foi visto (com suas palavras)"><input className={inputCls} name="title" required minLength={2} maxLength={300} /></Field>
              <Field label="Preço (só se publicado)"><input className={inputCls} name="price" maxLength={20} inputMode="decimal" /></Field>
              <Field label="Link público"><input className={inputCls} type="url" name="source_url" required /></Field>
              <Field label="Data da observação"><input className={inputCls} type="date" name="observed_on" max={day} defaultValue={day} /></Field>
              <Field label="Observação"><textarea className={inputCls} name="note" rows={2} maxLength={1000} /></Field>
              <button className={buttonCls + " self-end justify-self-start"}>Registrar</button>
            </form>
          </Card>
        )}
        <Card title="Concorrentes">
          {!competitors.length ? <p className="text-sm text-stone-600">Nenhum concorrente cadastrado.</p> : (
            <ul className="space-y-2 text-sm">
              {competitors.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{c.name}</span>
                  {c.site_url && <a className="underline" href={c.site_url} target="_blank" rel="noreferrer">site</a>}
                  {c.notes && <span className="text-stone-600">{c.notes}</span>}
                  {!c.active && <Badge tone="warn">Inativo</Badge>}
                  {manager && (
                    <form action={toggleCompetitor}>
                      <input type="hidden" name="id" value={c.id} /><input type="hidden" name="active" value={c.active ? "0" : "1"} />
                      <button className={ghostCls}>{c.active ? "Desativar" : "Reativar"}</button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}
          {manager && (
            <form action={addCompetitor} className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Nome"><input className={inputCls} name="name" required minLength={2} maxLength={160} /></Field>
              <Field label="Site"><input className={inputCls} type="url" name="site_url" /></Field>
              <Field label="Notas"><input className={inputCls} name="notes" maxLength={1000} /></Field>
              <button className={buttonCls + " self-end justify-self-start"}>Cadastrar concorrente</button>
            </form>
          )}
        </Card>
      </div>
    </>
  );
}
