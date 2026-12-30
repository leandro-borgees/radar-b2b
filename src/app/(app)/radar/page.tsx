import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { isStale } from "@/modules/radar/deadline";
import { saveEvent } from "./actions";
import { LIST_LABEL, Tabs } from "./parts";

const SIZE = 20;

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; lista?: string; p?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const page = Math.max(1, Number(params.p) || 1);
  let query = supabase.from("events").select("id,name,edition,city,state,starts_on,list_status,verified_at,date_changed_at")
    .eq("workspace_id", workspace.id).order("starts_on", { ascending: true, nullsFirst: false }).order("id")
    .range((page - 1) * SIZE, page * SIZE);
  if (params.q) query = query.ilike("name", `%${params.q.replace(/[\\%_]/g, "\\$&")}%`);
  if (params.lista && params.lista in LIST_LABEL) query = query.eq("list_status", params.lista);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const base = `/radar?${new URLSearchParams({ q: params.q ?? "", lista: params.lista ?? "" })}`;
  return (
    <>
      <PageHeader title="Radar de eventos" hint="Eventos, expositores e evidências" />
      <Tabs />
      <Flash params={params} />
      <form className="mb-4 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
        <input className={inputCls} name="q" defaultValue={params.q} placeholder="Buscar evento" aria-label="Buscar evento" />
        <select className={inputCls} name="lista" defaultValue={params.lista ?? ""} aria-label="Status da lista">
          <option value="">Todas as listas</option>
          {Object.entries(LIST_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!data.length ? <Empty>Nenhum evento. Cadastre abaixo, importe um arquivo ou configure uma fonte.</Empty> : (
        <ul className="space-y-2">
          {data.slice(0, SIZE).map((e) => (
            <li key={e.id}>
              <Link href={`/radar/eventos/${e.id}`} className="block rounded-lg border border-line bg-surface p-3">
                <p className="font-medium">{e.name} · {e.edition}</p>
                <p className="text-sm text-muted">{date(e.starts_on)} · {[e.city, e.state].filter(Boolean).join("/") || "cidade não informada"} · verificado em {date(e.verified_at, workspace.timezone)}</p>
                <p className="mt-1 flex flex-wrap gap-1">
                  <Badge>{LIST_LABEL[e.list_status]}</Badge>
                  {e.date_changed_at && <Badge tone="warn">Data mudou</Badge>}
                  {isStale(e.verified_at) && <Badge tone="warn">Sinal desatualizado</Badge>}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} hasNext={data.length > SIZE} base={base} />
      <details className="mt-6">
        <summary className="cursor-pointer text-sm font-semibold text-ink">+ Novo evento</summary>
        <div className="mt-3"><Card>
          <form action={saveEvent} className="grid gap-3 sm:grid-cols-2">
            <Field label="Nome"><input className={inputCls} name="name" required /></Field>
            <Field label="Organizador"><input className={inputCls} name="organizer" /></Field>
            <Field label="Cidade"><input className={inputCls} name="city" /></Field>
            <Field label="UF"><input className={inputCls} name="state" maxLength={2} /></Field>
            <Field label="Início"><input className={inputCls} type="date" name="starts_on" /></Field>
            <Field label="Fim"><input className={inputCls} type="date" name="ends_on" /></Field>
            <Field label="Link"><input className={inputCls} type="url" name="url" /></Field>
            <button className={buttonCls + " self-end"}>Registrar evento</button>
          </form>
        </Card></div>
      </details>
    </>
  );
}
