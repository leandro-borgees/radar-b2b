import Link from "next/link";
import { redirect } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, inputCls, NextStepBanner, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { clusters, counters, originsSummary } from "@/modules/leads/aggregate";
import { isUnapproached, PROXIMITY_LABEL, STATE_LABEL, STATE_TONE, type LeadState } from "@/modules/leads/lead";
import { loadLeads } from "./data";
import { recalculateAll } from "./actions";

export const dynamic = "force-dynamic";
const PAGE_SIZE = 30;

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
  if (sp.proximidade) {
    list = list.filter((l) => {
      const label = l.proximity === "ate_30" ? "Feira em até 30 dias" : l.proximity === "31_90" ? "Feira em 31–90 dias"
        : l.proximity === "mais_90" ? "Feira há mais de 90 dias" : "Sem feira ligada";
      return label === sp.proximidade;
    });
  }
  if (sp.contato === "com") list = list.filter((l) => l.canApproach);
  if (sp.contato === "sem") list = list.filter((l) => !l.canApproach);
  if (sp.evento) list = list.filter((l) => l.eventId === sp.evento);
  if (sp.nao_abordados === "1") list = list.filter((l) => isUnapproached(l.state));

  const sorted = [...list].sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.createdAt.localeCompare(a.createdAt));
  const page = Math.max(1, Number(sp.p) || 1);
  const shown = sorted.slice(0, page * PAGE_SIZE);
  const hasActiveFilter = !!(sp.segmento || sp.porte || sp.proximidade || sp.contato || sp.evento || sp.nao_abordados);

  const kpis = counters(leads, now);
  const origins = originsSummary(leads, events, now);
  const groups = clusters(leads);

  const qs = (over: Record<string, string | undefined>) => {
    const merged = { ...sp, p: undefined, ...over };
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) params.set(k, v);
    const s = params.toString();
    return s ? `/leads?${s}` : "/leads";
  };

  return (
    <>
      <PageHeader title="Leads novos" hint="O que o sistema achou, de onde veio e quem abordar primeiro." />
      <Flash params={sp} />

      {(() => {
        const semScore = leads.filter((l) => l.score === null).length;
        return semScore > 0 ? (
          <NextStepBanner action={<form action={recalculateAll}><button className={buttonCls}>Recalcular chance de todos</button></form>}>
            {semScore} de {leads.length} lead(s) ainda sem chance calculada (falta ramo e/ou contato, ou nunca rodou).
          </NextStepBanner>
        ) : null;
      })()}

      <div className="mb-4 grid gap-3 grid-cols-2 lg:grid-cols-6">
        {kpis.map((k) => (
          <Link key={k.key} href={k.key === "nao_abordados" ? qs({ nao_abordados: "1" }) : k.key === "pode_abordar" ? qs({ contato: "com" }) : "/leads"}
            className="rounded-lg border border-line bg-surface p-3 hover:border-gold-line" title={k.formula}>
            <p className="text-2xl font-semibold text-cofre">{k.value}</p>
            <p className="text-xs text-muted">{k.label}</p>
          </Link>
        ))}
      </div>

      {!leads.length ? (
        <NextStepBanner action={<Link className={buttonCls} href="/radar">Configurar fontes</Link>}>
          Nenhum lead em andamento ainda. Configure uma fonte (feira ou sinal) para começar a achar leads.
        </NextStepBanner>
      ) : !shown.length ? (
        <Empty>Nenhum lead encontrado com esses filtros. <Link className="underline" href="/leads">Limpar filtros</Link>.</Empty>
      ) : null}

      <Card title="De onde vieram">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {origins.fromEvents.map((e) => (
            <Link key={e.id} href={qs({ evento: e.id })} className="rounded-lg border border-line bg-surface p-3 text-sm hover:border-gold-line">
              <p className="font-medium">{e.name}</p>
              <p className="text-muted">{date(e.startsOn)} · {e.total} lead(s), {e.novos} novo(s), {e.naoAbordados} não abordado(s)</p>
            </Link>
          ))}
          {!!origins.semEvento && (
            <div className="rounded-lg border border-line bg-surface p-3 text-sm">
              <p className="font-medium">Sem feira ligada</p>
              <p className="text-muted">{origins.semEvento} lead(s) de sinais ou contato direto</p>
            </div>
          )}
          {!origins.fromEvents.length && !origins.semEvento && <Empty>Nenhuma feira ou fonte com leads ainda.</Empty>}
        </div>
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-4">
        <div className="lg:col-span-1 space-y-4">
          <Card title="Por ramo">
            <ul className="space-y-1 text-sm">
              {groups.porSegmento.slice(0, 8).map((g) => (
                <li key={g.label}><Link href={qs({ segmento: g.label })} className="flex justify-between hover:text-cofre">
                  <span>{g.label}</span><span className="text-muted">{g.total} ({g.naoAbordados} novo)</span></Link></li>
              ))}
            </ul>
          </Card>
          <Card title="Por porte">
            <ul className="space-y-1 text-sm">
              {groups.porPorte.map((g) => (
                <li key={g.label}><Link href={qs({ porte: g.label })} className="flex justify-between hover:text-cofre">
                  <span>{g.label}</span><span className="text-muted">{g.total} ({g.naoAbordados} novo)</span></Link></li>
              ))}
            </ul>
          </Card>
          <Card title="Por proximidade da feira">
            <ul className="space-y-1 text-sm">
              {groups.porProximidade.map((g) => (
                <li key={g.label}><Link href={qs({ proximidade: g.label })} className="flex justify-between hover:text-cofre">
                  <span>{g.label}</span><span className="text-muted">{g.total} ({g.naoAbordados} novo)</span></Link></li>
              ))}
            </ul>
          </Card>
          <Card title="Contato">
            <ul className="space-y-1 text-sm">
              {groups.contato.map((g) => (
                <li key={g.label}><Link href={qs({ contato: g.label.startsWith("Com") ? "com" : "sem" })} className="flex justify-between hover:text-cofre">
                  <span>{g.label}</span><span className="text-muted">{g.total} ({g.naoAbordados} novo)</span></Link></li>
              ))}
            </ul>
          </Card>
        </div>

        <div className="lg:col-span-3">
          <form className="mb-3 flex flex-wrap gap-2">
            <input className={inputCls + " flex-1"} name="q" defaultValue={sp.q} placeholder="Buscar por empresa ou ramo" aria-label="Buscar" />
            {sp.segmento && <input type="hidden" name="segmento" value={sp.segmento} />}
            {sp.porte && <input type="hidden" name="porte" value={sp.porte} />}
            {sp.proximidade && <input type="hidden" name="proximidade" value={sp.proximidade} />}
            {sp.contato && <input type="hidden" name="contato" value={sp.contato} />}
            {sp.evento && <input type="hidden" name="evento" value={sp.evento} />}
            <button className={ghostCls}>Buscar</button>
          </form>
          {hasActiveFilter && (
            <p className="mb-3 text-sm text-muted">Filtro ativo. <Link className="underline" href={qs({ q: sp.q, segmento: undefined, porte: undefined, proximidade: undefined, contato: undefined, evento: undefined, nao_abordados: undefined })}>Limpar</Link></p>
          )}

          <ul className="space-y-2">
            {shown.map((l) => (
              <li key={l.id}>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-medium">{l.companyName}</p>
                      <p className="text-sm text-muted">{l.segment} · {[l.city, l.uf].filter(Boolean).join("/") || "cidade não informada"}</p>
                      <p className="mt-1 text-sm text-muted">
                        {l.eventName ? `${l.eventName} · ${date(l.eventStartsOn)}` : "Sem feira ligada"}
                        {l.proximity && ` · ${PROXIMITY_LABEL[l.proximity]}`}
                      </p>
                    </div>
                    <div className="text-right">
                      <Badge tone={STATE_TONE[l.state as LeadState]}>{STATE_LABEL[l.state as LeadState]}</Badge>
                      <p className="mt-1 text-sm">
                        {l.score === null ? <span className="text-muted">Score ainda não calculado</span>
                          : <>Chance {l.score} ({l.scoreClass}) · cobertura {l.scoreCoverage}%</>}
                      </p>
                    </div>
                  </div>
                  {!!l.scoreLines.length && (
                    <p className="mt-1 text-xs text-muted">{l.scoreLines.slice(0, 3).map((ln) => ln.reason).join(" · ")}</p>
                  )}
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <p className="text-xs text-muted">{l.canApproach ? "Pode abordar agora" : l.hasContact ? "Tem contato, sem permissão confirmada" : "Sem contato utilizável"}</p>
                    <Link className={buttonCls} href={`/leads/${l.id}`}>Ver e abordar</Link>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
          {sorted.length > shown.length && (
            <div className="mt-3 text-center">
              <Link className={ghostCls} href={qs({ p: String(page + 1) })}>Carregar mais ({sorted.length - shown.length} restante(s))</Link>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
