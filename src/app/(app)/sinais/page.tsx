import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { SearchableSelect } from "@/components/searchable-select";
import { requireContext } from "@/lib/auth";
import { date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { orIlike, PAGE_SIZE, pageNumber, searchTerm } from "@/modules/crm/util";
import { isoTimestamp } from "@/modules/radar/text";
import { deadlines, DISMISS_REASONS, FACT_LABEL, FACT_LEVELS, type FactLevel } from "@/modules/intel/rules";
import { classifyFront, EVENT_KINDS, KIND_LABEL, KINDS, STATUS_LABEL, STATUSES, type Front, type Kind, type Status } from "@/modules/signals/signal";
import { FEEDBACK_LABELS, lastConfirmation, lastPreviewedContacts } from "@/modules/signals/service";
import { computeReadiness, READINESS_LABEL } from "@/modules/signals/readiness";
import { CONTACT_KIND_LABEL } from "@/modules/signals/commercial-knowledge";
import { classifySignalNature, NATURE_LABEL } from "@/modules/signals/opportunity-nature";
import { suggestContactMessage, type EventContext } from "@/modules/signals/contact";
import { accept, acceptByCriteria, acceptSelected, completeEvidence, dismiss, enrichContact, feedback, importSignals, investigate, review } from "./actions";
import { NewSignal, SmartSearch } from "./ai-panels";
import { SignalContact } from "./signal-contact";

// Vale para as server actions desta tela; a busca na web pode levar minutos.
export const maxDuration = 300;

type Row = {
  id: string; kind: Kind; status: Status; company_id: string | null; company_name: string; company_document: string | null; company_domain: string | null;
  description: string; occurs_on: string | null; city: string | null; region: string | null; zone: string | null;
  source_name: string; source_url: string | null; evidence: string | null; score: number | null; confidence: number | null;
  priority: number | null; fact_level: FactLevel; published_on: string | null; collected_at: string; validated_at: string | null;
  expires_on: string | null; dismiss_reason: string | null; opportunity_id: string | null; phone: string | null;
  history: { at: string; action: string; note?: string }[];
};
type Params = { status?: string; tipo?: string; fato?: string; regiao?: string; q?: string; p?: string; revisar?: string; empresa?: string; ok?: string; erro?: string; frente?: string; cluster?: string; desde?: string; ate?: string; fonte?: string };

const HISTORY: Record<string, string> = { accepted: "Aceito", dismissed: "Descartado", needs_review: "Enviado para revisão",
  validated: "Revisado", expired: "Expirado", checked: "Fonte conferida", feedback: "Avaliação", enrichment: "Canal de contato proposto",
  confirmation: "Investigação complementar" };
const CHANNEL_LABEL = { site: "Site", email: "E-mail", phone: "Telefone" };
const NA = "não informado";
const FRONT_LABEL: Record<Front, string> = { explicit: "Demanda explícita", signal: "Sinal antecipado", public_purchase: "Licitação pública" };
const FRONTS: Front[] = ["explicit", "signal", "public_purchase"];
/** Mesma régua do relatório de prospecção (src/modules/signals/prospecting.ts): A>=70, B>=40, C abaixo. */
type Cluster = "A" | "B" | "C";
const clusterOf = (priority: number | null): Cluster => ((priority ?? 0) >= 70 ? "A" : (priority ?? 0) >= 40 ? "B" : "C");
const CLUSTERS: Cluster[] = ["A", "B", "C"];

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const status: Status = STATUSES.find((s) => s === params.status) ?? "new";
  const kind = KINDS.find((k) => k === params.tipo);
  const fact = FACT_LEVELS.find((f) => f === params.fato);
  const frente = FRONTS.find((f) => f === params.frente);
  const cluster = CLUSTERS.find((c) => c === params.cluster);
  const linkedin = params.fonte === "linkedin";
  const term = searchTerm(params.q), region = searchTerm(params.regiao);
  const desde = isoTimestamp(params.desde), ate = isoTimestamp(params.ate);
  const page = pageNumber(params.p);
  const tz = workspace.timezone, day = today(tz);

  let query = supabase.from("signals")
    .select("id,kind,status,company_id,company_name,company_document,company_domain,description,occurs_on,city,region,zone,source_name,source_url,evidence,score,confidence,priority,fact_level,published_on,collected_at,validated_at,expires_on,dismiss_reason,opportunity_id,phone,history")
    .eq("workspace_id", workspace.id).eq("status", status);
  if (kind) query = query.eq("kind", kind);
  if (fact) query = query.eq("fact_level", fact);
  if (frente) query = query.in("kind", KINDS.filter((k) => classifyFront(k) === frente));
  if (cluster === "A") query = query.gte("priority", 70);
  else if (cluster === "B") query = query.gte("priority", 40).lt("priority", 70);
  else if (cluster === "C") query = query.or("priority.lt.40,priority.is.null");
  if (linkedin) query = query.ilike("source_name", "LinkedIn%");
  if (term) query = query.or(orIlike(["company_name", "description"], term));
  if (region) query = query.or(orIlike(["city", "region", "zone"], region));
  // Ver o que uma execução específica do agente trouxe (link a partir de /sinais/pesquisas).
  if (desde) query = query.gte("collected_at", desde);
  if (ate) query = query.lt("collected_at", ate);
  // Intenção (prioridade), depois o que vence antes, depois a nota.
  const { data, error } = await query
    .order("priority", { ascending: false, nullsFirst: false })
    .order("expires_on", { ascending: true, nullsFirst: false })
    .order("score", { ascending: false, nullsFirst: false }).order("id")
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (error) throw new Error(error.message);
  const rows = data as Row[];
  const eventCompanyIds = [...new Set(rows.filter((s) => s.company_id && EVENT_KINDS.includes(s.kind)).map((s) => s.company_id!))];
  const participations = eventCompanyIds.length
    ? (await supabase.from("participations").select("company_id,event_id,observed_at")
        .eq("workspace_id", workspace.id).in("company_id", eventCompanyIds).order("observed_at", { ascending: false })).data as
        { company_id: string; event_id: string; observed_at: string }[] ?? []
    : [];
  const eventIds = [...new Set(participations.map((p) => p.event_id))];
  const events = eventIds.length
    ? (await supabase.from("events").select("id,name,city,starts_on").eq("workspace_id", workspace.id).in("id", eventIds)).data as
        { id: string; name: string; city: string | null; starts_on: string | null }[] ?? []
    : [];
  const eventById = new Map(events.map((e) => [e.id, e]));
  const eventByCompanyId = new Map<string, EventContext>();
  for (const p of participations) {
    if (eventByCompanyId.has(p.company_id)) continue;
    const e = eventById.get(p.event_id);
    if (e) eventByCompanyId.set(p.company_id, { name: e.name, occursOn: e.starts_on, city: e.city });
  }
  const similar = params.revisar && params.empresa
    ? (await supabase.from("companies").select("id,name").eq("workspace_id", workspace.id).eq("id", params.empresa).maybeSingle()).data
    : null;

  const baseFilters = new URLSearchParams(Object.entries({ tipo: kind, fato: fact, frente, cluster, q: params.q, regiao: params.regiao, desde, ate })
    .filter((e): e is [string, string] => Boolean(e[1])));
  const filters = linkedin ? new URLSearchParams([...baseFilters, ["fonte", "linkedin"]]) : baseFilters;
  const link = (s: Status) => `/sinais?${new URLSearchParams([["status", s], ...filters])}`;

  return (
    <>
      <PageHeader title="Sinais" hint="Intenção de compra: o que abordar primeiro, com fonte e prazo">
        <Link className={ghostCls} href="/sinais/pesquisas">Pesquisas e desempenho</Link>
        <Link className={ghostCls} href="/sinais/fontes">Fontes de coleta</Link>
      </PageHeader>
      <Flash params={params} />
      <nav aria-label="Origem dos sinais" className="mb-3 flex flex-wrap gap-2">
        <Link href={`/sinais?${new URLSearchParams([["status", status], ...baseFilters])}`} aria-current={!linkedin ? "page" : undefined}
          className={!linkedin ? buttonCls : ghostCls}>Todos</Link>
        <Link href={`/sinais?${new URLSearchParams([["status", status], ...baseFilters, ["fonte", "linkedin"]])}`} aria-current={linkedin ? "page" : undefined}
          className={linkedin ? buttonCls : ghostCls}>Radar LinkedIn</Link>
      </nav>
      {similar && (
        <div className="mb-4">
          <Card title={`Já existe a empresa "${similar.name}"`}>
            <div className="flex flex-wrap gap-2">
              <form action={accept}>
                <input type="hidden" name="id" value={params.revisar} />
                <input type="hidden" name="company_id" value={similar.id} />
                <button className={buttonCls}>É a mesma: usar o cadastro</button>
              </form>
              <form action={accept}>
                <input type="hidden" name="id" value={params.revisar} />
                <input type="hidden" name="new_company" value="1" />
                <button className={ghostCls}>É outra: criar empresa</button>
              </form>
            </div>
          </Card>
        </div>
      )}
      {desde && (
        <p className="mb-3 rounded-md bg-stone-100 p-3 text-sm">
          Mostrando só os sinais de uma execução específica do agente ({date(desde, tz)}).{" "}
          <Link className="underline" href={`/sinais?status=${status}`}>Ver todos</Link>
        </p>
      )}
      <nav aria-label="Situação dos sinais" className="mb-3 flex flex-wrap gap-2">
        {STATUSES.map((s) => (
          <Link key={s} href={link(s)} aria-current={s === status ? "page" : undefined}
            className={s === status ? buttonCls : ghostCls}>{STATUS_LABEL[s]}</Link>
        ))}
      </nav>
      <form className="mb-4 grid gap-2 sm:grid-cols-7">
        <input type="hidden" name="status" value={status} />
        {linkedin && <input type="hidden" name="fonte" value="linkedin" />}
        {desde && <input type="hidden" name="desde" value={desde} />}
        {ate && <input type="hidden" name="ate" value={ate} />}
        <input className={inputCls} name="q" defaultValue={params.q} aria-label="Buscar empresa ou descrição" placeholder="Empresa ou descrição" />
        <SearchableSelect name="tipo" defaultValue={kind ?? ""} placeholder="Todos os tipos" ariaLabel="Tipo" allLabel="Todos os tipos"
          options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))} />
        <select className={inputCls} name="fato" defaultValue={fact ?? ""} aria-label="Fato, hipótese ou previsão">
          <option value="">Fato, hipótese e previsão</option>
          {FACT_LEVELS.map((f) => <option key={f} value={f}>{FACT_LABEL[f]}</option>)}
        </select>
        <select className={inputCls} name="frente" defaultValue={frente ?? ""} aria-label="Demanda explícita, sinal antecipado ou licitação">
          <option value="">Qualquer frente</option>
          {FRONTS.map((f) => <option key={f} value={f}>{FRONT_LABEL[f]}</option>)}
        </select>
        <select className={inputCls} name="cluster" defaultValue={cluster ?? ""} aria-label="Cluster A, B ou C">
          <option value="">Qualquer cluster</option>
          {CLUSTERS.map((c) => <option key={c} value={c}>Cluster {c}</option>)}
        </select>
        <input className={inputCls} name="regiao" defaultValue={params.regiao} aria-label="Cidade, região ou zona" placeholder="Cidade, região ou zona" />
        <button className={ghostCls}>Filtrar</button>
      </form>

      {status === "new" && rows.length > 0 && (
        <details className="mb-4 rounded-lg border border-line bg-surface p-3">
          <summary className="cursor-pointer text-sm font-medium">Aceitar em lote</summary>
          <div className="mt-3 space-y-4">
            <form id="batch" action={acceptSelected}>
              <button className={buttonCls}>Aceitar os marcados</button>
              <span className="ml-2 text-sm text-muted">Marque as caixas na lista (até 20).</span>
            </form>
            <form action={acceptByCriteria} className="flex flex-wrap items-end gap-3 text-sm">
              <Field label="Prioridade mínima"><input className={inputCls} type="number" name="min_priority" min={1} max={100} required /></Field>
              <Field label="Tipo">
                <select className={inputCls} name="kind" defaultValue="">
                  <option value="">Qualquer</option>
                  {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                </select>
              </Field>
              <label className="flex items-center gap-2"><input type="checkbox" name="confirmed" />Só fato confirmado</label>
              <label className="flex items-center gap-2"><input type="checkbox" name="with_source" defaultChecked />Só com link da fonte</label>
              <button className={ghostCls}>Aceitar pelos critérios</button>
            </form>
          </div>
        </details>
      )}

      {!rows.length ? <Empty>Nenhum sinal com esses filtros.</Empty> : (
        <ul className="space-y-2">
          {rows.slice(0, PAGE_SIZE).map((s) => {
            const d = deadlines(s.kind, s.occurs_on, workspace.commercial_rules);
            const open = s.status === "new" || s.status === "needs_review";
            const late = d.deadlineOn && day > d.deadlineOn;
            const doubt = s.status === "needs_review" ? [...s.history].reverse().find((h) => h.action === "needs_review")?.note : null;
            return (
              <li key={s.id} className="rounded-lg border border-line bg-surface p-3">
                <div className="flex flex-wrap items-center gap-2">
                  {s.status === "new" && <input type="checkbox" form="batch" name="ids" value={s.id} aria-label={`Marcar ${s.company_name}`} />}
                  <p className="font-medium">{s.company_name}</p>
                  <Badge tone={(s.priority ?? 0) >= 70 ? "good" : "neutral"}>Prioridade {s.priority ?? NA}</Badge>
                  {s.kind !== "public_purchase" && <Badge tone={clusterOf(s.priority) === "A" ? "good" : clusterOf(s.priority) === "B" ? "neutral" : "warn"}>Cluster {clusterOf(s.priority)}</Badge>}
                  <Badge>{FRONT_LABEL[classifyFront(s.kind)]}</Badge>
                  <Badge>{KIND_LABEL[s.kind]}</Badge>
                  <Badge tone={s.fact_level === "confirmed" ? "good" : "warn"}>{FACT_LABEL[s.fact_level]}</Badge>
                  {(() => {
                    const readiness = computeReadiness({ status: s.status, factLevel: s.fact_level, sourceUrl: s.source_url, contacts: lastPreviewedContacts(s.history) });
                    const tone = readiness === "approached" || readiness === "ready_to_approach" ? "good"
                      : readiness === "needs_investigation" ? "warn" : "neutral";
                    return <Badge tone={tone}>{READINESS_LABEL[readiness]}</Badge>;
                  })()}
                  {s.kind !== "public_purchase" && (() => {
                    const nature = classifySignalNature({ kind: s.kind, status: s.status, factLevel: s.fact_level,
                      occursOn: s.occurs_on, dismissReason: s.dismiss_reason, evidence: s.evidence, description: s.description });
                    const tone = nature === "imediata" ? "good" : nature === "antecipada" ? "neutral" : "warn";
                    return <Badge tone={tone}>{NATURE_LABEL[nature]}</Badge>;
                  })()}
                </div>
                <p className="mt-1 text-sm">{s.description}</p>
                {doubt && <p className="mt-1 text-sm text-amber-900">Revisar: {doubt}</p>}
                {s.status === "dismissed" && <p className="mt-1 text-sm text-muted">Motivo do descarte: {s.dismiss_reason ?? NA}</p>}
                {s.status === "evidence_pending" && <p className="mt-1 text-sm text-amber-900">Evidência pendente: achado observado, mas a URL original ainda não foi capturada — complete abaixo para mandar para revisão.</p>}
                <div className="mt-2 grid gap-x-4 gap-y-1 text-sm text-muted sm:grid-cols-2">
                  <div>Fonte: {s.source_url ? <a className="underline" href={s.source_url} target="_blank" rel="noreferrer">{s.source_name}</a> : `${s.source_name} (sem link)`}</div>
                  <div>Confiança: {s.confidence === null ? NA : `${s.confidence}/100`}{s.score !== null && ` · nota ${s.score}`}</div>
                  <div>Ocorre em: {s.occurs_on ? date(s.occurs_on) : NA}</div>
                  <div>Local: {[s.city, s.zone, s.region].filter(Boolean).join(" · ") || NA}</div>
                  <div>Abordar: {d.approachFrom ? `de ${date(d.approachFrom)} a ${date(d.approachUntil)}` : "sem janela calculada"}</div>
                  <div className={late ? "text-red-900" : undefined}>
                    {s.kind === "public_purchase" ? "Propostas até" : "Limite para produzir e entregar"}: {d.deadlineOn ? date(d.deadlineOn) : NA}
                    {late && " (vencido: confirmar viabilidade)"}
                  </div>
                  <div>Publicado: {s.published_on ? date(s.published_on) : NA} · coletado: {date(s.collected_at, tz)}</div>
                  <div>Validado: {s.validated_at ? date(s.validated_at, tz) : "ainda não"}{s.expires_on && ` · vale até ${date(s.expires_on)}`}</div>
                  <div>CNPJ: {s.company_document ?? NA} · site: {s.company_domain ?? NA}</div>
                  <div>Evidência: {s.evidence ?? NA}</div>
                  <div>Contato comercial: {s.opportunity_id ? <Link className="underline" href={`/funil/${s.opportunity_id}`}>ver na oportunidade</Link> : "ainda não apurado (disponível após aceitar)"}</div>
                </div>
                {s.kind === "public_purchase" && <p className="mt-1 text-xs text-muted">Edital aberto não é venda confirmada.</p>}
                {d.deadlineOn && d.assumed.length > 0 && <p className="mt-1 text-xs text-muted">Prazo calculado com dias padrão em {d.assumed.length} etapa(s); ajuste em Configurações &gt; Operação.</p>}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {open && <form action={accept}><input type="hidden" name="id" value={s.id} /><button className={buttonCls}>Aceitar</button></form>}
                  {s.status === "needs_review" && (
                    <form action={review}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="decision" value="approve" /><button className={ghostCls}>Confirmar revisão</button></form>
                  )}
                  {(s.status === "new" || s.status === "dismissed" || s.status === "expired") && (
                    <form action={review}><input type="hidden" name="id" value={s.id} /><button className={ghostCls}>{s.status === "new" ? "Marcar revisão" : "Reabrir para revisão"}</button></form>
                  )}
                  {open && (
                    <form action={dismiss} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="id" value={s.id} />
                      <select className={inputCls + " !w-auto"} name="reason" required defaultValue="" aria-label="Motivo do descarte">
                        <option value="" disabled>Motivo…</option>
                        {DISMISS_REASONS.map((r) => <option key={r}>{r}</option>)}
                      </select>
                      <input className={inputCls + " !w-40"} name="note" maxLength={200} aria-label="Observação do descarte" placeholder="Observação" />
                      <button className={ghostCls}>Descartar</button>
                    </form>
                  )}
                  {s.status === "evidence_pending" && (
                    <form action={completeEvidence} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="id" value={s.id} />
                      <input className={inputCls + " !w-64"} name="url" type="url" required placeholder="URL da publicação encontrada" aria-label="URL da publicação" />
                      <button className={ghostCls}>Complementar evidência</button>
                    </form>
                  )}
                  {s.opportunity_id && <Link className="text-sm underline" href={`/funil/${s.opportunity_id}`}>Ver oportunidade</Link>}
                  {!s.opportunity_id && (
                    <form action={enrichContact}>
                      <input type="hidden" name="id" value={s.id} />
                      <button className={ghostCls}>Buscar canal de contato</button>
                    </form>
                  )}
                  {!s.opportunity_id && (
                    <form action={investigate}>
                      <input type="hidden" name="id" value={s.id} />
                      <button className={ghostCls}>Investigar mais</button>
                    </form>
                  )}
                </div>
                {(() => {
                  const candidates = lastPreviewedContacts(s.history);
                  return candidates.length > 0 && (
                    <p className="mt-2 text-sm text-muted">
                      Canal(is) possível(is), não verificado(s): {candidates.map((c, i) =>
                        <span key={i}>{i > 0 && "; "}{CHANNEL_LABEL[c.channel]}: {c.value}
                          {c.kind && ` (${CONTACT_KIND_LABEL[c.kind as keyof typeof CONTACT_KIND_LABEL] ?? c.kind})`}
                          {c.sourceUrl && <> — <a href={c.sourceUrl} target="_blank" rel="noreferrer" className="underline">fonte</a></>}
                        </span>)}
                    </p>
                  );
                })()}
                {(() => {
                  const confirmation = lastConfirmation(s.history);
                  return confirmation && <p className="mt-2 text-sm text-muted">Investigação complementar: {confirmation}</p>;
                })()}
                {open && (
                  <SignalContact signalId={s.id} phone={s.phone}
                    suggested={suggestContactMessage({ companyName: s.company_name, description: s.description,
                      event: (s.company_id && eventByCompanyId.get(s.company_id)) || null })} />
                )}
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer text-muted">Avaliar este sinal</summary>
                  <form action={feedback} className="mt-2 flex flex-wrap items-center gap-2">
                    <input type="hidden" name="id" value={s.id} />
                    <select className={inputCls + " !w-auto"} name="label" required defaultValue="" aria-label="Avaliação do sinal">
                      <option value="" disabled>Avaliação…</option>
                      {FEEDBACK_LABELS.map((l) => <option key={l}>{l}</option>)}
                    </select>
                    <input className={inputCls + " !w-40"} name="note" maxLength={200} aria-label="Observação da avaliação" placeholder="Observação" />
                    <button className={ghostCls}>Registrar avaliação</button>
                  </form>
                </details>
                {s.history.length > 0 && (
                  <details className="mt-2 text-xs text-muted">
                    <summary className="cursor-pointer">Histórico</summary>
                    <ul>{s.history.map((h, i) => <li key={i}>{date(h.at, tz)}: {HISTORY[h.action] ?? h.action}{h.note && ` (${h.note})`}</li>)}</ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Pagination page={page} hasNext={rows.length > PAGE_SIZE} base={link(status)} />

      <div className="mt-6 space-y-4">
        <SmartSearch />
        <Card title="Importar planilha (CSV ou XLSX)">
          <form action={importSignals} className="flex flex-wrap items-end gap-3">
            <Field label="Arquivo (até 500 linhas, 1 MB)"><input className={inputCls + " min-w-0"} type="file" name="file" required accept=".csv,.xlsx" /></Field>
            <button className={buttonCls}>Importar</button>
          </form>
          <p className="mt-2 text-sm text-muted">
            Colunas: Empresa e Descrição (obrigatórias); Tipo, Data, Cidade, Fonte, Link, Evidência, CNPJ, Site, Publicado.
          </p>
        </Card>
        <NewSignal />
      </div>
    </>
  );
}
