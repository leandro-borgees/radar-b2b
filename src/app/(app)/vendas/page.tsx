import { canonicalStage } from "@/modules/crm/stages";
import Link from "next/link";
import { Badge, buttonCls, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { firstResponses, loadSuppressions } from "@/modules/cadence/context";
import { contactBlock } from "@/modules/cadence/eligibility";
import { contextualApproach } from "@/modules/crm/approach";
import { awaitingReply, buildQueue, rowContacts, rowName, type Filter, type QueueRow } from "@/modules/crm/queue";
import { commercialMembers } from "@/modules/crm/server";
import { ensureStages } from "@/modules/crm/service";
import { pageNumber } from "@/modules/crm/util";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { inboundSince } from "@/modules/scoring/sla";
import { NEGOTIATION_STAGES } from "@/modules/whatsapp/eligibility";
import { assign, registerResult } from "./actions";
import { ContactLinks } from "./contact-links";

const SIZE = 25;
type Row = QueueRow & {
  stage_id: string; signal: string; created_at: string;
  companies: (NonNullable<QueueRow["companies"]> & { segment: string | null }) | null;
};

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace, user, role } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const filter: Filter = {
    contact: sp.contato === "sem" || sp.contato === "todos" ? sp.contato : "com",
    owner: sp.dono === "minhas" || sp.dono === "sem" ? sp.dono : "todas",
  };
  const stages = await ensureStages(supabase, workspace.id);
  const open = stages.filter((s) => s.kind === "open").map((s) => s.id);
  const contact = "id,name,email,phone,whatsapp_permission,status,department";
  // Retorno marcado para o futuro e o filtro de responsável já saem no banco (buildQueue descartaria).
  const now = new Date();
  const [rows, suppressions] = await Promise.all([
    fetchAll<Row>((a, b) => {
      let q = supabase.from("opportunities")
      .select(`id,title,company_id,owner_id,stage_id,next_action_at,score,score_class,score_detail,manual_priority,signal,signal_reason,dedupe_key,first_origin,inbound_at,first_response_at,created_at,companies(name,city,state,domain,segment,contacts(${contact})),contacts(${contact}),events(id,name,starts_on,approach_text)`)
      .eq("workspace_id", workspace.id).eq("needs_triage", false).in("stage_id", open)
        .or(`next_action_at.is.null,next_action_at.lte.${now.toISOString()}`);
      if (filter.owner === "minhas") q = q.eq("owner_id", user.id);
      if (filter.owner === "sem") q = q.is("owner_id", null);
      return q.order("id").range(a, b);
    }),
    loadSuppressions(supabase, workspace.id),
  ]);
  // Suprimido conta como descadastrado na ordenação.
  for (const r of rows) {
    for (const c of rowContacts(r)) if (contactBlock(c, suppressions)) c.whatsapp_permission = "opted_out";
  }
  const responded = await firstResponses(supabase, workspace.id,
    rows.filter((r) => !r.first_response_at && inboundSince({ ...r, signal: r.signal, created_at: r.created_at })).map((r) => r.id));
  for (const r of rows) r.first_response_at ??= responded.get(r.id) ?? null;
  const queue = buildQueue(rows, filter, user.id, now) as Row[];
  const page = pageNumber(sp.p), list = queue.slice((page - 1) * SIZE, page * SIZE);
  const members = await commercialMembers(workspace.id);
  const base = `/vendas?contato=${filter.contact}&dono=${filter.owner}`;
  const back = page > 1 ? `${base}&p=${page}` : base;

  // Só se menciona feira ou inauguração com fato comprovado.
  const companyIds = list.flatMap((r) => r.company_id ?? []), ids = list.map((r) => r.id);
  const proofs: { company_id: string; event_id: string; evidence_url: string | null; verified_at: string | null }[] = [];
  const signals: { opportunity_id: string; kind: string; description: string }[] = [];
  for (const part of chunks(companyIds)) {
    const { data, error } = await supabase.from("participations").select("company_id,event_id,evidence_url,verified_at")
      .eq("workspace_id", workspace.id).in("company_id", part);
    if (error) throw new Error(error.message);
    proofs.push(...data);
  }
  if (ids.length) {
    const { data, error } = await supabase.from("signals").select("opportunity_id,kind,description")
      .eq("workspace_id", workspace.id).eq("fact_level", "confirmed").in("opportunity_id", ids);
    if (error) throw new Error(error.message);
    signals.push(...data);
  }

  return (
    <>
      <PageHeader title="Fila de contato" hint={`${queue.length} oportunidade(s) para abordar, de todas as origens. Retornos vencidos e inbound sem resposta primeiro; depois prioridade manual e score.`}>
        <Link className={ghostCls} href="/hoje">Central comercial</Link>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <select className={inputCls + " sm:max-w-48"} name="contato" defaultValue={filter.contact} aria-label="Contato">
          <option value="com">Com contato</option><option value="sem">Sem contato</option><option value="todos">Todas</option>
        </select>
        <select className={inputCls + " sm:max-w-48"} name="dono" defaultValue={filter.owner} aria-label="Responsável">
          <option value="todas">Todos os responsáveis</option><option value="minhas">Minhas</option><option value="sem">Sem responsável</option>
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!list.length ? <Empty>Nada na fila com esse filtro.</Empty> : (
        <>
          <form id="atribuir" action={assign} className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <input type="hidden" name="back" value={back} />
            {role !== "sales" && (
              <select className={inputCls + " sm:max-w-64"} name="owner_id" defaultValue={user.id} aria-label="Atribuir a">
                {members.map((m) => <option key={m.userId} value={m.userId}>{m.email}</option>)}
              </select>
            )}
            <button className={ghostCls}>{role === "sales" ? "Pegar as marcadas" : "Atribuir as marcadas"}</button>
          </form>
          <ul className="space-y-2">{list.map((r) => {
            const people = rowContacts(r);
            const c = people.find((p) => p.whatsapp_permission !== "opted_out" && (p.phone || p.email)) ?? people.find((p) => p.phone || p.email) ?? null;
            const inbound = !!inboundSince(r);
            const proof = proofs.find((p) => p.company_id === r.company_id && p.event_id === r.events?.id && (p.evidence_url || p.verified_at));
            const signal = signals.find((s) => s.opportunity_id === r.id);
            const approach = contextualApproach({
              company: rowName(r), workspace: workspace.name, inbound,
              event: proof && r.events ? { name: r.events.name, template: r.events.approach_text, evidence: proof.evidence_url ?? "participação verificada" } : null,
              confirmedSignal: signal ? { kind: signal.kind, evidence: signal.description } : null,
              segment: r.companies?.segment, department: c?.department,
            });
            const found = stages.find((s) => s.id === r.stage_id);
            const owner = members.find((m) => m.userId === r.owner_id)?.email;
            return (
              <li key={r.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
                <div className="flex flex-wrap items-baseline gap-2">
                  <input type="checkbox" name="ids" value={r.id} form="atribuir" aria-label={`Marcar ${rowName(r)}`} />
                  <Link className="font-medium underline" href={`/funil/${r.id}`}>{rowName(r)}</Link>
                  {awaitingReply(r) && <Badge tone="bad">Inbound sem resposta</Badge>}
                  {r.next_action_at && <Badge tone="warn">Retorno</Badge>}
                  <Badge>{r.score_class ? `Classe ${r.score_class} (${r.score})` : "Sem score"}</Badge>
                  <span className="text-stone-600">{[r.events?.name, [r.companies?.city, r.companies?.state].filter(Boolean).join("/"), owner].filter(Boolean).join(" · ")}</span>
                </div>
                <p className="mt-1 text-xs text-stone-600">{approach.label} — base: {approach.evidence}</p>
                {c ? (
                  <div className="mt-2">
                    <ContactLinks contact={c} suppressions={suppressions} text={approach.text} opportunityId={r.id} back={back} discard
                      purpose={inbound ? "inbound" : found && NEGOTIATION_STAGES.includes(canonicalStage(found)) ? "proposal" : "prospecting"} />
                  </div>
                ) : <p className="mt-2 text-stone-600">Sem contato. {r.companies?.domain && <a className="underline" href={`https://${r.companies.domain}`} target="_blank" rel="noreferrer">Abrir o site</a>}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <Link className="underline" href={`/cadencias?opp=${r.id}`}>Cadência</Link>
                  {r.events && <Link className="text-stone-500 underline" href={`/radar/eventos/${r.events.id}#abordagem`}>Editar mensagem da feira</Link>}
                </div>
                <form action={registerResult} className="mt-2 flex flex-wrap gap-2">
                  <input type="hidden" name="back" value={back} /><input type="hidden" name="id" value={r.id} />
                  <button className={buttonCls} name="result" value="interested">Falei: há interesse</button>
                  <button className={ghostCls} name="result" value="no_answer">Não atendeu</button>
                  <button className={ghostCls} name="result" value="refused">Sem interesse</button>
                </form>
              </li>
            );
          })}</ul>
        </>
      )}
      <Pagination page={page} hasNext={queue.length > page * SIZE} base={base} />
    </>
  );
}
