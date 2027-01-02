import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Badge, buttonCls, Card, dangerGhostCls, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { contextualApproach } from "@/modules/crm/approach";
import { SIGNAL_LABEL, type Signal } from "@/modules/crm/types";
import { waLink } from "@/modules/crm/util";
import { whatsappConfirmed } from "@/modules/contacts/classify";
import { canApproach, hasContact, humanSegment, leadState, STATE_LABEL, STATE_TONE } from "@/modules/leads/lead";
import { pitchFor } from "@/modules/prospecting/pitch";
import { discardLead, markAnswered, markApproached } from "../actions";

export const dynamic = "force-dynamic";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const ctx = await requireContext();
  if (!COMMERCIAL.includes(ctx.role)) redirect("/inicio");
  const { id } = await params;
  const sp = await searchParams;

  const opp = await ctx.supabase.from("opportunities")
    .select("id,company_id,contact_id,event_id,stage_id,created_at,first_response_at,inbound_at,signal,signal_reason,score,score_class,score_coverage,score_detail")
    .eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle();
  if (opp.error) throw new Error(opp.error.message);
  if (!opp.data) notFound();
  const o = opp.data;

  const [stages, company, byCompanyContacts, directContact, event, outreach, manual] = await Promise.all([
    ctx.supabase.from("funnel_stages").select("id,kind").eq("workspace_id", ctx.workspace.id),
    o.company_id ? ctx.supabase.from("companies")
      .select("id,name,city,state,size_band,segment,prospect_segment,cnae,activity_description")
      .eq("workspace_id", ctx.workspace.id).eq("id", o.company_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    o.company_id ? ctx.supabase.from("contacts")
      .select("id,name,email,phone,status,whatsapp_permission,permission_source,permission_at,job_title")
      .eq("workspace_id", ctx.workspace.id).eq("company_id", o.company_id) : Promise.resolve({ data: [], error: null }),
    o.contact_id ? ctx.supabase.from("contacts")
      .select("id,name,email,phone,status,whatsapp_permission,permission_source,permission_at,job_title")
      .eq("workspace_id", ctx.workspace.id).eq("id", o.contact_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    o.event_id ? ctx.supabase.from("events").select("id,name,starts_on,approach_text")
      .eq("workspace_id", ctx.workspace.id).eq("id", o.event_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    ctx.supabase.from("outreach_messages").select("id").eq("workspace_id", ctx.workspace.id).eq("opportunity_id", id).eq("direction", "out").limit(1),
    ctx.supabase.from("activities").select("id").eq("workspace_id", ctx.workspace.id).eq("opportunity_id", id).eq("kind", "contact_manual").limit(1),
  ]);
  if (stages.error) throw new Error(stages.error.message);
  if (company.error) throw new Error(company.error.message);

  const lostIds = new Set(stages.data.filter((s) => s.kind === "lost").map((s) => s.id));
  const state = leadState({
    stageKind: lostIds.has(o.stage_id) ? "lost" : "open",
    firstResponseAt: o.first_response_at, approached: !!(outreach.data?.length || manual.data?.length),
  });

  const contacts = [...(byCompanyContacts.data ?? []), ...(directContact.data ? [directContact.data] : [])]
    .filter((c, i, arr) => arr.findIndex((x) => x.id === c.id) === i);
  const segmentKey = company.data?.prospect_segment ?? company.data?.segment ?? null;
  const pitch = pitchFor(segmentKey);
  const approach = contextualApproach({
    company: company.data?.name ?? "a empresa", workspace: ctx.workspace.name,
    event: event.data ? { name: event.data.name, evidence: "Participação observada na feira.", template: event.data.approach_text } : null,
    inbound: !!o.inbound_at, segment: segmentKey,
  });
  const message = pitch ? pitch.message(company.data?.name ?? "") : approach.text;
  const argument = pitch?.argument ?? approach.label;
  const waContact = contacts.find(whatsappConfirmed);
  const emailContact = contacts.find((c) => c.email);
  const signalLabel = SIGNAL_LABEL[o.signal as Signal] ?? o.signal;

  return (
    <>
      <PageHeader title={company.data?.name ?? "Lead sem empresa vinculada"}>
        <Link className={ghostCls} href="/leads">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge>
        {o.score === null ? <Badge tone="neutral">Score ainda não calculado</Badge>
          : <Badge tone={o.score_class === "A" ? "good" : o.score_class === "C" ? "warn" : "neutral"}>Chance {o.score} ({o.score_class}) · cobertura {o.score_coverage}%</Badge>}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card title="Quem é">
            <p className="text-sm">{humanSegment(company.data ?? { segment: null, prospect_segment: null, cnae: null })}
              {" · "}{[company.data?.city, company.data?.state].filter(Boolean).join("/") || "cidade não informada"}
              {company.data?.size_band ? ` · porte ${company.data.size_band}` : ""}</p>
            <p className="mt-1 text-sm text-muted">{company.data?.activity_description?.trim() || "Descrição não informada."}</p>
          </Card>
          <Card title="De onde veio">
            <p className="text-sm">{event.data ? `${event.data.name} · ${date(event.data.starts_on)}` : "Sem feira ligada a este lead."}</p>
            <p className="mt-1 text-sm text-muted">Sinal: {signalLabel}{o.signal_reason ? ` — ${o.signal_reason}` : ""}</p>
          </Card>
          <Card title="Por que agora">
            {!(o.score_detail?.lines?.length) ? <p className="text-sm text-muted">Sem motivos registrados — recalcule a chance.</p> : (
              <ul className="space-y-1 text-sm">
                {o.score_detail.lines.map((l: { key: string; label: string; points: number | null; reason: string }) => (
                  <li key={l.key} className={l.points === null ? "text-muted" : ""}>
                    {l.label}: {l.points === null ? "sem dado" : `${l.points} pontos`} — {l.reason}
                  </li>
                ))}
              </ul>
            )}
            {!!o.score_detail?.blocks?.length && <p className="mt-2 text-sm text-red">Bloqueios: {o.score_detail.blocks.join("; ")}</p>}
          </Card>
          <Card title="Contatos">
            {!contacts.length ? <p className="text-sm text-muted">Nenhum contato registrado ainda.</p> : (
              <ul className="space-y-1 text-sm">
                {contacts.map((c) => (
                  <li key={c.id}>{c.name}{c.job_title ? ` (${c.job_title})` : ""} — {c.phone ?? "sem telefone"} / {c.email ?? "sem e-mail"}</li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-xs text-muted">
              {canApproach(contacts) ? "Pode abordar agora." : hasContact(contacts) ? "Tem contato, mas sem permissão de WhatsApp confirmada (só e-mail serve por ora)." : "Sem contato utilizável ainda."}
            </p>
          </Card>
        </div>

        <div className="space-y-4">
          <Card title={`O que apresentar — ${argument}`}>
            {pitch ? (
              <ul className="mb-2 flex flex-wrap gap-2 text-xs">
                {pitch.options.map((op) => <li key={op} className="rounded-full border border-line px-2 py-1">{op}</li>)}
              </ul>
            ) : <p className="mb-2 text-xs text-muted">Ramo ainda sem opções de produto cadastradas — argumento genérico por ocasião.</p>}
            <Field label="Mensagem sugerida (edite antes de enviar)">
              <textarea className={inputCls} rows={5} defaultValue={message} aria-label="Mensagem sugerida" />
            </Field>
            <p className="mt-1 text-xs text-muted">Preço, prazo e condições: nunca prometidos aqui — seguem por orçamento, a combinar.</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {waContact?.phone ? (
                <a className={ghostCls} href={waLink(waContact.phone, message)} target="_blank" rel="noreferrer">Abrir no WhatsApp</a>
              ) : emailContact?.email ? (
                <a className={ghostCls} href={`mailto:${emailContact.email}?subject=${encodeURIComponent("Vô Cosmo")}&body=${encodeURIComponent(message)}`}>Abrir e-mail para {emailContact.email}</a>
              ) : (
                <p className="text-xs text-muted">Sem canal com permissão confirmada — busque um contato antes de abordar.</p>
              )}
              <Link className={ghostCls} href="/vendas">Abrir na Fila</Link>
            </div>
          </Card>

          <Card title="Ações">
            <div className="flex flex-wrap items-center gap-2">
              <form action={markApproached}><input type="hidden" name="id" value={id} />
                <button className={buttonCls} disabled={!hasContact(contacts)}>Marcar abordado</button></form>
              <form action={markAnswered}><input type="hidden" name="id" value={id} />
                <button className={ghostCls} disabled={!!o.first_response_at}>Marcar respondeu</button></form>
              <form action={discardLead}><input type="hidden" name="id" value={id} />
                <button className={dangerGhostCls}>Descartar</button></form>
            </div>
            {!hasContact(contacts) && (
              <p className="mt-2 text-xs text-muted">Só dá para marcar abordado com um contato registrado — busque o telefone ou e-mail primeiro.</p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
