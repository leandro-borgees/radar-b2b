import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, NextStepBanner, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { ALERTS, filterItems, SECTIONS, type Item } from "@/modules/crm/queue";
import { commercialMembers } from "@/modules/crm/server";
import { isProtected } from "@/modules/crm/service";
import { isoToZoned, pageNumber } from "@/modules/crm/util";
import { loadReport } from "@/modules/reports/data";
import type { Line } from "@/modules/scoring/score";
import { logQuick, recalcScores, savePlan, setPriority } from "./actions";
import { loadCentral, loadIndicators } from "./data";

const SIZE = 15;
const SLA = { pending: ["Responder em até", "warn"], overdue: ["SLA estourado desde", "bad"], met: ["Respondido no SLA", "good"], late: ["Respondido fora do SLA", "warn"] } as const;

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { supabase, workspace, user, role } = await requireContext(COMMERCIAL);
  const tz = workspace.timezone;
  const [items, ind, report, members, settings] = await Promise.all([
    loadCentral(supabase, workspace),
    loadIndicators(supabase, workspace),
    loadReport(supabase, workspace.id, role, { from: today(tz, new Date(Date.now() - 30 * 86_400_000)), to: today(tz) }, tz,
      ["spend", "received", "response"]),
    commercialMembers(workspace.id),
    supabase.from("radar_settings").select("daily_capacity").eq("workspace_id", workspace.id).maybeSingle(),
  ]);
  const filter = {
    q: sp.q, section: sp.secao && Object.hasOwn(SECTIONS, sp.secao) ? sp.secao : "",
    alert: sp.alerta && Object.hasOwn(ALERTS, sp.alerta) ? sp.alerta : "",
    scoreClass: ["A", "B", "C"].includes(sp.classe ?? "") ? sp.classe : "",
    owner: sp.dono === "eu" || sp.dono === "sem" ? sp.dono : "", event: sp.evento === "sem" ? "sem" : "",
  };
  const filtered = filterItems(items, filter, user.id);
  const page = pageNumber(sp.p), list = filtered.slice((page - 1) * SIZE, page * SIZE);
  const query = new URLSearchParams(Object.entries({ q: filter.q ?? "", secao: filter.section, alerta: filter.alert,
    classe: filter.scoreClass ?? "", dono: filter.owner, evento: filter.event }).filter(([, v]) => v));
  const base = `/hoje?${query}`;
  const back = page > 1 ? `${base}&p=${page}` : base;
  const blocked = new Map(await Promise.all(list.flatMap((i) => (i.opp?.company_id ? [i.opp.company_id] : []))
    .map(async (id) => [id, await isProtected(supabase, workspace.id, id)] as const)));
  const owner = (id: string | null) => (id === user.id ? "Você" : members.find((m) => m.userId === id)?.email ?? "Sem responsável");
  const late = items.filter((i) => i.sections.includes("atrasos")).length;

  const stats: [string, string][] = [
    ["Empresas únicas", String(ind.companies)], ["Contatos", String(ind.contacts)],
    ["Empresas com contato utilizável", String(ind.companiesWithContact)],
    ["Empresas qualificadas", String(ind.qualified)], ["Empresas abordadas", String(ind.contacted)],
    ["Empresas que responderam", String(ind.answered)],
    ["Propostas publicadas e válidas", report.can.pipeline ? String(report.proposals.count) : "não informado"],
    ["Vendas", report.can.pipeline ? String(report.result.orders) : "não informado"],
    ["Margem das vendas", report.can.finance && report.result.marginCents !== null ? brl(report.result.marginCents) : "não informado"],
    ["Perdas", String(ind.losses)],
    ["Tempo até o 1º atendimento (mediana)", ind.responseMinutes === null ? "não informado" : `${Math.round(ind.responseMinutes)} min`],
  ];

  return (
    <>
      <PageHeader title="Central comercial" hint={`${items.length} item(ns) de todas as origens; ${late} em atraso${settings.data?.daily_capacity ? ` · capacidade diária configurada: ${settings.data.daily_capacity}` : ""}.`}>
        <div className="flex flex-wrap gap-2">
          <form action={recalcScores}><input type="hidden" name="back" value={back} /><button className={ghostCls}>Recalcular chance</button></form>
          <Link className={ghostCls} href="/vendas">Fila de contato</Link>
          <Link className={ghostCls} href="/cadencias">Cadências</Link>
        </div>
      </PageHeader>
      <Flash params={sp} />
      <div className="mb-4"><NextStepBanner action={<Link className={buttonCls} href="/vendas">Ir para a fila de contato</Link>}>
        <p className="text-sm font-medium">
          {late > 0
            ? `${late} item(ns) em atraso de um total de ${items.length}. Comece por esses.`
            : items.length > 0
              ? `${items.length} item(ns) para hoje, nenhum em atraso.`
              : "Nenhum item pendente para hoje."}
        </p>
      </NextStepBanner></div>
      <details className="mb-4">
        <summary className="cursor-pointer text-sm font-medium">Indicadores dos últimos 30 dias</summary>
        <dl className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          {stats.map(([label, v]) => <div key={label} className="rounded-control border border-line bg-surface p-2"><dt className="text-xs text-muted">{label}</dt><dd className="num font-medium text-ink">{v}</dd></div>)}
        </dl>
        {report.can.finance && report.result.withoutCost > 0 && <p className="mt-1 text-xs text-muted">{report.result.withoutCost} venda(s) sem custo lançado ficam fora da margem.</p>}
      </details>
      <form className="mb-4 flex flex-wrap items-center gap-2">
        <input className={inputCls + " max-w-sm flex-1"} name="q" defaultValue={sp.q} placeholder="Buscar empresa ou título" aria-label="Buscar" />
        <button className={ghostCls}>Buscar</button>
        <details className="w-full" open={!!(filter.section || filter.alert || filter.scoreClass || filter.owner || filter.event)}>
          <summary className="cursor-pointer text-sm font-medium text-ink2">Filtros</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
            <select className={inputCls} name="secao" defaultValue={filter.section} aria-label="Seção"><option value="">Todas as seções</option>
              {Object.entries(SECTIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <select className={inputCls} name="alerta" defaultValue={filter.alert} aria-label="Alerta"><option value="">Todos os alertas</option>
              {Object.entries(ALERTS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <select className={inputCls} name="classe" defaultValue={filter.scoreClass} aria-label="Classe da chance"><option value="">Todas as classes</option>
              <option value="A">Classe A</option><option value="B">Classe B</option><option value="C">Classe C</option></select>
            <select className={inputCls} name="dono" defaultValue={filter.owner} aria-label="Responsável"><option value="">Todos os responsáveis</option>
              <option value="eu">Minhas</option><option value="sem">Sem responsável</option></select>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="evento" value="sem" defaultChecked={!!filter.event} /> Sem evento</label>
            <button className={ghostCls}>Aplicar filtros</button>
          </div>
        </details>
      </form>
      {!list.length ? <Empty>Nada encontrado. {items.length ? <Link className="underline" href="/hoje">Limpar filtros</Link> : <Link className="underline" href="/sinais">Ver sinais</Link>}</Empty> : (
        <div className="space-y-3">{list.map((i) => <ItemCard key={i.key} item={i} />)}</div>
      )}
      <Pagination page={page} hasNext={filtered.length > page * SIZE} base={base} />
    </>
  );

  function ItemCard({ item }: { item: Item }) {
    const o = item.opp;
    if (!o) {
      return (
        <Card title={item.title}>
          <p className="mb-1 flex flex-wrap gap-1">{item.sections.map((s) => <Badge key={s}>{SECTIONS[s]}</Badge>)}</p>
          <p className="break-words text-sm">{item.loose!.detail}{item.dueAt && ` · ${date(item.dueAt, tz)}`}</p>
          <Link className="text-sm underline" href={item.loose!.href}>Abrir</Link>
        </Card>
      );
    }
    const lines = (o.score_detail as { lines?: Line[] } | null)?.lines ?? [];
    const isBlockedAccount = !!o.company_id && blocked.get(o.company_id);
    const hidden = <><input type="hidden" name="id" value={o.id} /><input type="hidden" name="back" value={back} /></>;
    return (
      <Card title={item.title}>
        <p className="mb-2 flex flex-wrap gap-1">
          {item.sections.map((s) => <Badge key={s} tone={s === "atrasos" ? "bad" : "neutral"}>{SECTIONS[s]}</Badge>)}
          {item.sla && <Badge tone={SLA[item.sla.state][1]}>{SLA[item.sla.state][0]}{item.sla.state === "pending" || item.sla.state === "overdue" ? ` ${date(item.sla.dueAt, tz)}` : ""}</Badge>}
          <Badge tone={o.score_class === "A" ? "good" : "neutral"}>{o.score === null ? "Chance não calculada" : o.score_class ? `Classe ${o.score_class} · chance ${o.score}` : `Sem classe (bloqueada) · chance ${o.score}`}</Badge>
          {o.score_coverage !== null && <Badge>Cobertura {o.score_coverage}%</Badge>}
          {o.manual_priority && <Badge tone="warn">Prioridade {o.manual_priority}</Badge>}
          {item.alerts.map((a) => <Badge key={a} tone="warn">{ALERTS[a]}</Badge>)}
        </p>
        <p className="text-sm"><Link className="underline" href={`/funil/${o.id}`}>{o.title}</Link> · {o.stage_name} · {owner(o.owner_id)}</p>
        <p className="break-words text-sm text-muted">{o.signal_reason}</p>
        <p className="text-sm">Próximo passo: {o.next_action ?? "não informado"}{item.dueAt && ` · prazo ${date(item.dueAt, tz)}`}</p>
        {o.score_detail?.blocks?.length ? <p className="text-sm text-amber-900">Bloqueios: {o.score_detail.blocks.join("; ")}.</p> : null}
        {o.priority_reason && <p className="text-sm">Motivo da prioridade: {o.priority_reason}</p>}
        {lines.length > 0 && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer">Como a chance foi calculada</summary>
            <ul className="mt-1">{lines.map((l) => <li key={l.key}>{l.label}: {l.points === null ? "desconhecido" : `${l.points} de ${l.weight}`} — {l.reason}</li>)}</ul>
          </details>
        )}
        {isBlockedAccount ? <p className="mt-2 text-sm text-amber-900">Conta protegida: não faça prospecção. Fale com a gestão comercial.</p> : (
          <div className="mt-3 flex flex-wrap items-start gap-2">
            <form action={logQuick} className="flex flex-wrap gap-2">{hidden}
              <button className={ghostCls} name="kind" value="contact">Registrar contato feito</button>
              <button className={ghostCls} name="kind" value="reply">Cliente respondeu</button>
            </form>
            <Link className={ghostCls} href={`/cadencias?opp=${o.id}`}>Mensagem e cadência</Link>
            <details className="w-full">
              <summary className="cursor-pointer text-sm font-medium">Planejar e priorizar</summary>
              <form action={savePlan} className="mt-2 grid gap-2 sm:grid-cols-2">{hidden}
                <Field label="Próxima ação"><input className={inputCls} name="next_action" defaultValue={o.next_action ?? ""} /></Field>
                <Field label="Quando"><input className={inputCls} type="datetime-local" name="next_action_at" defaultValue={o.next_action_at ? isoToZoned(o.next_action_at, tz) : ""} /></Field>
                <Field label="Entrega desejada"><input className={inputCls} type="date" name="desired_delivery" defaultValue={o.desired_delivery ?? ""} /></Field>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="assume" /> Assumir como responsável</label>
                <button className={ghostCls}>Salvar plano</button>
              </form>
              <form action={setPriority} className="mt-3 grid gap-2 sm:grid-cols-2">{hidden}
                <Field label="Prioridade manual"><select className={inputCls} name="priority" defaultValue={o.manual_priority ?? ""}>
                  <option value="">Nenhuma (vale o score)</option><option value="1">1 - urgente</option><option value="2">2 - alta</option><option value="3">3 - atenção</option></select></Field>
                <Field label="Justificativa"><input className={inputCls} name="reason" defaultValue={o.priority_reason ?? ""} /></Field>
                <button className={ghostCls}>Salvar prioridade</button>
              </form>
            </details>
          </div>
        )}
      </Card>
    );
  }
}
