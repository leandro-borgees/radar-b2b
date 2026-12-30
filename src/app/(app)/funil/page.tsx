import Link from "next/link";
import { Badge, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { OpportunityForm } from "@/modules/crm/forms";
import { uuid } from "@/modules/crm/schemas";
import { commercialMembers } from "@/modules/crm/server";
import { ensureStages } from "@/modules/crm/service";
import { StageMove } from "@/modules/crm/stage-move";
import { SIGNAL_LABEL, type Signal } from "@/modules/crm/types";
import { orIlike, PAGE_SIZE, pageNumber, searchTerm } from "@/modules/crm/util";
import { newOpportunity } from "../empresas/actions";
import { moveOpportunity } from "./actions";

const KANBAN_LIMIT = 200;
type Row = {
  id: string; title: string; stage_id: string; owner_id: string | null; signal: Signal; next_action_at: string | null;
  needs_triage: boolean; companies: { name: string } | null;
};

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const kanban = sp.view === "kanban";
  const page = pageNumber(sp.p), term = searchTerm(sp.q);
  const [stages, members] = await Promise.all([ensureStages(supabase, workspace.id), commercialMembers(workspace.id)]);
  const stage = stages.find((s) => s.id === sp.etapa)?.id ?? "";
  const resp = sp.resp === "eu" || sp.resp === "sem" ? sp.resp : uuid.safeParse(sp.resp).data ?? "";
  const signal = sp.sinal && Object.hasOwn(SIGNAL_LABEL, sp.sinal) ? sp.sinal : "";
  const overdue = sp.atrasadas === "1";
  const now = new Date().toISOString();

  let query = supabase.from("opportunities")
    .select("id,title,stage_id,owner_id,signal,next_action_at,needs_triage,companies(name)")
    .eq("workspace_id", workspace.id).order("next_action_at", { ascending: true, nullsFirst: false }).order("id");
  query = kanban ? query.limit(KANBAN_LIMIT) : query.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (term) query = query.or(orIlike(["title", "signal_reason"], term));
  if (stage) query = query.eq("stage_id", stage);
  if (resp === "sem") query = query.is("owner_id", null);
  else if (resp) query = query.eq("owner_id", resp === "eu" ? user.id : resp);
  if (signal) query = query.eq("signal", signal);
  if (overdue) query = query.lt("next_action_at", now);
  const { data, error } = await query;
  const all = (data ?? []) as unknown as Row[];
  const rows = kanban ? all : all.slice(0, PAGE_SIZE);

  const filters = new URLSearchParams(Object.entries({ q: sp.q ?? "", etapa: stage, resp, sinal: signal, atrasadas: overdue ? "1" : "" }).filter(([, v]) => v));
  const view = (v: string) => `/funil?${new URLSearchParams([...filters, ["view", v]])}`;
  const owner = (id: string | null) => members.find((m) => m.userId === id)?.email ?? "Sem responsável";
  const stageName = (id: string) => stages.find((s) => s.id === id)?.name;
  const late = (r: Row) => !!r.next_action_at && Date.parse(r.next_action_at) < Date.parse(now);

  return (
    <>
      <PageHeader title="Funil">
        <div className="flex flex-wrap gap-2">
          <Link className={ghostCls} href={view(kanban ? "lista" : "kanban")}>{kanban ? "Ver em lista" : "Ver em kanban"}</Link>
        </div>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap items-center gap-2">
        {kanban && <input type="hidden" name="view" value="kanban" />}
        <input className={inputCls + " max-w-sm flex-1"} name="q" defaultValue={sp.q} placeholder="Buscar título ou motivo" aria-label="Buscar" />
        <button className={ghostCls}>Buscar</button>
        <details className="w-full" open={!!(stage || resp || signal || overdue)}>
          <summary className="cursor-pointer text-sm font-medium text-ink2">Filtros</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-3 lg:grid-cols-4">
            <select className={inputCls} name="etapa" defaultValue={stage} aria-label="Etapa"><option value="">Todas as etapas</option>
              {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            <select className={inputCls} name="resp" defaultValue={resp} aria-label="Responsável"><option value="">Todos os responsáveis</option>
              <option value="eu">Minhas</option><option value="sem">Sem responsável</option>
              {members.map((m) => <option key={m.userId} value={m.userId}>{m.email}</option>)}</select>
            <select className={inputCls} name="sinal" defaultValue={signal} aria-label="Sinal"><option value="">Todos os sinais</option>
              {Object.entries(SIGNAL_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="atrasadas" value="1" defaultChecked={overdue} /> Retorno atrasado</label>
            <button className={ghostCls}>Aplicar filtros</button>
          </div>
        </details>
      </form>
      {error ? <Empty>Não foi possível carregar o funil.</Empty>
        : !stages.length ? <Empty>Funil sem etapas. Configure em Equipe e configurações.</Empty>
        : kanban ? (
          <>
            {all.length === KANBAN_LIMIT && <p className="mb-2 text-sm text-amber-900">Exibindo {KANBAN_LIMIT} oportunidades. Use os filtros para ver as demais.</p>}
            <div className="flex snap-x gap-3 overflow-x-auto pb-3">
              {stages.filter((s) => !stage || s.id === stage).map((s) => {
                const cards = rows.filter((r) => r.stage_id === s.id);
                return (
                  <section key={s.id} className="w-72 shrink-0 snap-start rounded-lg bg-bg2 p-2" aria-label={s.name}>
                    <h2 className="mb-2 text-sm font-medium">{s.name} ({cards.length})</h2>
                    <ul className="space-y-2">{cards.map((r) => (
                      <li key={r.id} className="space-y-1 rounded-md border border-line bg-surface p-3 text-sm">
                        <Link className="font-medium underline" href={`/funil/${r.id}`}>{r.title}</Link>
                        <p>{r.companies?.name ?? "Sem empresa"}</p>
                        <p className="break-all text-xs text-muted">{owner(r.owner_id)}</p>
                        {r.needs_triage && <Badge tone="warn">Triagem</Badge>}
                        {r.next_action_at && <Badge tone={late(r) ? "bad" : "neutral"}>Retorno {date(r.next_action_at, workspace.timezone)}</Badge>}
                        <StageMove action={moveOpportunity} id={r.id} current={r.stage_id} stages={stages} back={view("kanban")} />
                      </li>))}</ul>
                    {!cards.length && <p className="text-xs text-muted">Vazia</p>}
                  </section>
                );
              })}
            </div>
          </>
        ) : (
          <>
            {!rows.length ? <Empty>Nenhuma oportunidade encontrada.</Empty> : (
              <>
                <ul className="space-y-2 sm:hidden">
                  {rows.map((r) => (
                    <li key={r.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
                      <p className="font-medium"><Link className="underline" href={`/funil/${r.id}`}>{r.title}</Link>{" "}
                        {r.needs_triage && <Badge tone="warn">Triagem</Badge>}</p>
                      <p className="mt-1 text-muted">{r.companies?.name ?? "sem empresa"} · {stageName(r.stage_id)} · {owner(r.owner_id)}</p>
                      <Badge tone={late(r) ? "bad" : "neutral"}>{date(r.next_action_at, workspace.timezone)}</Badge>
                    </li>
                  ))}
                </ul>
                <div className="hidden sm:block">
                  <Table head={["Oportunidade", "Empresa", "Etapa", "Responsável", "Retorno"]}>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td><Link className="font-medium underline" href={`/funil/${r.id}`}>{r.title}</Link>{" "}
                          {r.needs_triage && <Badge tone="warn">Triagem</Badge>}</td>
                        <td>{r.companies?.name ?? "—"}</td><td>{stageName(r.stage_id)}</td><td>{owner(r.owner_id)}</td>
                        <td><Badge tone={late(r) ? "bad" : "neutral"}>{date(r.next_action_at, workspace.timezone)}</Badge></td>
                      </tr>))}
                  </Table>
                </div>
              </>
            )}
            <Pagination page={page} hasNext={all.length > PAGE_SIZE} base={`/funil?${filters}`} />
          </>
        )}
      <details className="mt-6">
        <summary className="cursor-pointer text-sm font-semibold text-ink">+ Nova oportunidade sem empresa</summary>
        <div className="mt-3"><Card>
          <p className="mb-3 text-sm text-muted">Para prospectar uma empresa, crie a oportunidade pela página dela.</p>
          <OpportunityForm action={newOpportunity} />
        </Card></div>
      </details>
    </>
  );
}
