import Link from "next/link";
import { redirect } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { SIGNAL_LABEL, type Signal } from "@/modules/crm/types";
import { clusters, counters, originsSummary } from "@/modules/leads/aggregate";
import { isUnapproached, PROXIMITY_LABEL, plural, STATE_LABEL, STATE_TONE, TIER_RANK, type LeadState } from "@/modules/leads/lead";
import { loadLeads } from "./data";
import { recalculateAll } from "./actions";

export const dynamic = "force-dynamic";
const PAGE_SIZE = 30;
const TIER_FILTER_VALUES = ["pode_abordar", "tem_sem_permissao", "sem_contato"] as const;

type Search = {
  q?: string; segmento?: string; porte?: string; proximidade?: string; contato?: string; evento?: string; p?: string;
  nao_abordados?: string; ok?: string; erro?: string;
};

export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const ctx = await requireContext();
  if (!COMMERCIAL.includes(ctx.role)) redirect("/inicio");
  const sp = await searchParams;
  const now = new Date();
  const { leads, events } = await loadLeads(ctx.supabase, ctx.workspace, now);

  let list = leads;
  if (sp.q) {
    const q = sp.q.toLowerCase();
    list = list.filter((l) => l.companyName.toLowerCase().includes(q) || l.segment.toLowerCase().includes(q));
  }
  if (sp.segmento) list = list.filter((l) => l.segment === sp.segmento);
  if (sp.porte) list = list.filter((l) => (l.sizeBand ?? "Porte não informado") === sp.porte);
  if (sp.proximidade) list = list.filter((l) => (l.proximity ? PROXIMITY_LABEL[l.proximity] : "Sem feira ligada") === sp.proximidade);
  if (sp.contato && (TIER_FILTER_VALUES as readonly string[]).includes(sp.contato)) list = list.filter((l) => l.tier === sp.contato);
  if (sp.evento) list = list.filter((l) => l.eventId === sp.evento);
  if (sp.nao_abordados === "1") list = list.filter((l) => isUnapproached(l.state));

  const sorted = [...list].sort((a, b) =>
    TIER_RANK[a.tier] - TIER_RANK[b.tier] || (b.score ?? -1) - (a.score ?? -1) || b.createdAt.localeCompare(a.createdAt));
  const page = Math.max(1, Number(sp.p) || 1);
  const shown = sorted.slice(0, page * PAGE_SIZE);
  const hasActiveFilter = !!(sp.segmento || sp.porte || sp.proximidade || sp.contato || sp.evento || sp.nao_abordados);

  const kpis = counters(leads, now);
  const origins = originsSummary(leads, events, now);
  const groups = clusters(leads);
  const semScore = leads.filter((l) => l.score === null).length;

  const qs = (over: Record<string, string | undefined>) => {
    const merged = { ...sp, p: undefined, ...over };
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) params.set(k, v);
    const s = params.toString();
    return s ? `/leads?${s}` : "/leads";
  };
  const qsAnchor = (over: Record<string, string | undefined>) => `${qs(over)}#lista`;

  return (
    <>
      <PageHeader title="Leads novos" hint="Quem abordar primeiro, de onde veio e por quê." />
      <Flash params={sp} />

      {/* Os 3 contadores somam o total: é a reconciliação que decide a lista. */}
      <div className="mb-1 grid gap-3 grid-cols-3">
        {kpis.tiers.map((t) => (
          <Link key={t.key} href={qsAnchor({ contato: t.key })} className="rounded-lg border border-line bg-surface p-3 hover:border-gold-line">
            <p className="text-2xl font-semibold text-cofre">{t.value}</p>
            <p className="text-xs font-medium">{t.label}</p>
            <p className="text-[11px] leading-snug text-muted">{t.hint}</p>
          </Link>
        ))}
      </div>
      <p className="mb-4 text-xs text-muted">
        {kpis.tiers[0].value} + {kpis.tiers[1].value} + {kpis.tiers[2].value} = {kpis.total} {plural(kpis.total, "lead", "leads")} em andamento.
      </p>
      <div className="mb-4 grid gap-3 grid-cols-3">
        <Link href="/leads" className="rounded-lg border border-line bg-surface p-3 hover:border-gold-line">
          <p className="text-xl font-semibold text-cofre">{kpis.novos30.value}</p>
          <p className="text-xs font-medium">{kpis.novos30.label}</p>
          <p className="text-[11px] leading-snug text-muted">{kpis.novos30.hint}</p>
        </Link>
        <div className="rounded-lg border border-line bg-surface p-3">
          <p className="text-xl font-semibold text-cofre">{kpis.aguardando.value}</p>
          <p className="text-xs font-medium">{kpis.aguardando.label}</p>
          <p className="text-[11px] leading-snug text-muted">{kpis.aguardando.hint}</p>
        </div>
        <div className="rounded-lg border border-line bg-surface p-3">
          <p className="text-xl font-semibold text-cofre">{kpis.respondidos.value}</p>
          <p className="text-xs font-medium">{kpis.respondidos.label}</p>
          <p className="text-[11px] leading-snug text-muted">{kpis.respondidos.hint}</p>
        </div>
      </div>

      {semScore > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted">
          <span>{semScore} {plural(semScore, "lead", "leads")} ainda sem chance calculada (nunca foi calculada).</span>
          <form action={recalculateAll}>
            <button className={ghostCls + " !px-2 !py-1 text-xs"}>Recalcular agora</button>
          </form>
        </div>
      )}

      {!leads.length ? (
        <Empty>Nenhum lead em andamento ainda. <Link className="underline" href="/radar">Configure uma fonte</Link> para começar.</Empty>
      ) : !shown.length ? (
        <Empty>Nenhum lead encontrado com esses filtros. <Link className="underline" href="/leads">Limpar filtros</Link>.</Empty>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-4">
        <div className="order-1 lg:order-2 lg:col-span-3">
          <form className="mb-3 flex flex-wrap gap-2" id="lista">
            <input className={inputCls + " flex-1"} name="q" defaultValue={sp.q} placeholder="Buscar por empresa ou ramo" aria-label="Buscar" />
            {sp.segmento && <input type="hidden" name="segmento" value={sp.segmento} />}
            {sp.porte && <input type="hidden" name="porte" value={sp.porte} />}
            {sp.proximidade && <input type="hidden" name="proximidade" value={sp.proximidade} />}
            {sp.contato && <input type="hidden" name="contato" value={sp.contato} />}
            {sp.evento && <input type="hidden" name="evento" value={sp.evento} />}
            <button className={ghostCls}>Buscar</button>
          </form>
          {hasActiveFilter && (
            <p className="mb-3 text-sm text-muted">Filtro ativo: {shown.length} de {leads.length}. <Link className="underline" href="/leads#lista">Limpar</Link></p>
          )}

          <ul className="space-y-2">
            {shown.map((l) => {
              const signalLabel = SIGNAL_LABEL[l.signal as Signal] ?? l.signal;
              return (
                <li key={l.id}>
                  <Card>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-medium">{l.companyName}</p>
                        <p className="text-sm text-muted">{l.segment} · {[l.city, l.uf].filter(Boolean).join("/") || "cidade não informada"}</p>
                        <p className="mt-1 text-sm text-muted">
                          {l.eventName ? `${l.eventName} · ${date(l.eventStartsOn)}` : `Sem feira ligada (${signalLabel})`}
                          {l.proximity && l.proximity !== "passada" && ` · ${PROXIMITY_LABEL[l.proximity]}`}
                        </p>
                      </div>
                      <div className="text-right">
                        <Badge tone={STATE_TONE[l.state as LeadState]}>{STATE_LABEL[l.state as LeadState]}</Badge>
                        <p className="mt-1 text-sm">
                          {l.score === null ? <span className="text-muted">Chance ainda não calculada</span>
                            : <>Chance {l.score} ({l.scoreClass}) · cobertura {l.scoreCoverage}%</>}
                        </p>
                      </div>
                    </div>
                    {!!l.scoreLines.length && (
                      <p className="mt-1 text-xs text-muted">{l.scoreLines.slice(0, 3).map((ln) => ln.reason).join(" · ")}</p>
                    )}
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <p className="text-xs text-muted">
                        {l.tier === "pode_abordar" ? "Pode abordar agora" : l.tier === "tem_sem_permissao" ? "Tem contato, sem permissão de WhatsApp" : "Sem contato utilizável"}
                      </p>
                      <Link className={l.tier === "pode_abordar" ? buttonCls : ghostCls} href={`/leads/${l.id}`}>
                        {l.tier === "pode_abordar" ? "Ver e abordar" : l.tier === "tem_sem_permissao" ? "Ver lead" : "Buscar contato"}
                      </Link>
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
          {sorted.length > shown.length && (
            <div className="mt-3 text-center">
              <Link className={ghostCls} href={qs({ p: String(page + 1) })}>Carregar mais ({sorted.length - shown.length} restante(s))</Link>
            </div>
          )}

          <div className="mt-6">
            <Card title="De onde vieram">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {origins.fromEvents.map((e) => (
                  <Link key={e.id} href={qsAnchor({ evento: e.id })} className="rounded-lg border border-line bg-surface p-3 text-sm hover:border-gold-line">
                    <p className="font-medium">{e.name}</p>
                    <p className="text-muted">{date(e.startsOn)} · {e.total} {plural(e.total, "lead", "leads")}, {e.novos} {plural(e.novos, "novo", "novos")}, {e.naoAbordados} não abordado(s)</p>
                  </Link>
                ))}
                {!!origins.semEvento && (
                  <div className="rounded-lg border border-line bg-surface p-3 text-sm">
                    <p className="font-medium">Sem feira ligada</p>
                    <p className="text-muted">{origins.semEvento} {plural(origins.semEvento, "lead", "leads")} de sinais ou contato direto</p>
                  </div>
                )}
                {!origins.fromEvents.length && !origins.semEvento && <Empty>Nenhuma feira ou fonte com leads ainda.</Empty>}
              </div>
            </Card>
          </div>
        </div>

        <div className="order-2 lg:order-1 lg:col-span-1 space-y-4">
          <Card title="Por ramo">
            {groups.segmentoVazio ? <p className="text-sm text-muted">Nenhum lead tem ramo identificado ainda.</p> : (
              <ul className="space-y-1 text-sm">
                {groups.porSegmento.slice(0, 8).map((g) => (
                  <li key={g.label}><Link href={qsAnchor({ segmento: g.label })} className="flex justify-between hover:text-cofre">
                    <span>{g.label}</span><span className="text-muted">{g.total} ({g.naoAbordados} novo)</span></Link></li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Por porte">
            {groups.porteVazio ? <p className="text-sm text-muted">Nenhum lead tem porte identificado ainda.</p> : (
              <ul className="space-y-1 text-sm">
                {groups.porPorte.map((g) => (
                  <li key={g.label}><Link href={qsAnchor({ porte: g.label })} className="flex justify-between hover:text-cofre">
                    <span>{g.label}</span><span className="text-muted">{g.total} ({g.naoAbordados} novo)</span></Link></li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Por proximidade da feira">
            <ul className="space-y-1 text-sm">
              {groups.porProximidade.map((g) => (
                <li key={g.label}><Link href={qsAnchor({ proximidade: g.label })} className="flex justify-between hover:text-cofre">
                  <span>{g.label}</span><span className="text-muted">{g.total} ({g.naoAbordados} novo)</span></Link></li>
              ))}
            </ul>
          </Card>
          <Card title="Contato">
            <ul className="space-y-1 text-sm">
              {groups.contato.map((g, i) => (
                <li key={g.label}><Link href={qsAnchor({ contato: TIER_FILTER_VALUES[i] })} className="flex justify-between hover:text-cofre">
                  <span>{g.label}</span><span className="text-muted">{g.total} ({g.naoAbordados} novo)</span></Link></li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
