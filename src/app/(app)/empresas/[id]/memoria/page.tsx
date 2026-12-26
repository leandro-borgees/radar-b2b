import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { CONFIDENCE, KINDS, loadMemory, SOURCES, STATUS } from "@/modules/companies/memory";
import { uuid } from "@/modules/crm/schemas";
import { workspaceMembers } from "@/modules/crm/server";
import { createFact, fixFact, removeFact, repurchaseOpportunity, toggleMemory } from "./actions";

const options = (map: Record<string, string>) => Object.entries(map).map(([k, v]) => <option key={k} value={k}>{v}</option>);

export default async function Page({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const m = await loadMemory(supabase, workspace.id, id.data, today(workspace.timezone));
  if (!m) notFound();
  const manager = role !== "sales";
  const authors = new Map((await workspaceMembers(workspace.id)).map((x) => [x.userId, x.email]));
  const off = m.disabled.company || m.disabled.workspace;
  const company = <input type="hidden" name="company_id" value={m.company.id} />;
  const toggle = (scope: "company" | "workspace", disabled: boolean, label: string) => (
    <form action={toggleMemory}>{company}<input type="hidden" name="scope" value={scope} />
      <input type="hidden" name="disabled" value={String(!disabled)} />
      <button className={ghostCls}>{disabled ? "Religar" : "Desligar"} memória {label}</button></form>
  );
  return (
    <>
      <PageHeader title={`Memória: ${m.company.name}`} hint="Cada informação tem fonte. Inferência não é fato.">
        <Link className={ghostCls} href={`/empresas/${m.company.id}`}>Voltar à empresa</Link>
        {manager && <a className={ghostCls} href={`/empresas/${m.company.id}/memoria/exportar`}>Exportar</a>}
      </PageHeader>
      <Flash params={await searchParams} />
      {m.unavailable && <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm">Os registros de memória não estão disponíveis: aplique a migração 0036.</p>}
      {off && <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm">Memória desligada {m.disabled.workspace ? "em toda a operação" : "para esta empresa"}: nada novo é gravado e os agentes não a consultam.</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Resumo atual"><ul className="list-disc pl-5 text-sm">{m.summary.map((s) => <li key={s}>{s}</li>)}</ul></Card>
        <Card title="Alertas de recompra e ocasião">
          {!m.repurchase.length ? <Empty>Nenhum alerta aberto. A rotina de pós-venda os cria a partir das compras.</Empty> : (
            <ul className="space-y-3 text-sm">{m.repurchase.map((a) => (
              <li key={a.id}><p><strong>{a.title}</strong> · a partir de {date(a.due_on)}</p><p className="text-stone-600">Evidência: {a.basis}</p>
                <form action={repurchaseOpportunity}>{company}<input type="hidden" name="action_id" value={a.id} />
                  <button className={ghostCls}>Criar oportunidade sugerida e tarefa</button></form></li>))}</ul>
          )}
        </Card>
        <Card title="Informações registradas">
          {!m.facts.length ? <Empty>Nada registrado.</Empty> : (
            <ul className="space-y-3 text-sm">{m.facts.map((f) => (
              <li key={f.id}>
                <p><Badge tone={f.status === "current" ? "good" : f.status === "contested" ? "warn" : "neutral"}>{STATUS[f.status]}</Badge>{" "}
                  {KINDS[f.kind]} · {f.key}: <strong>{f.value}</strong>{f.sensitivity === "restricted" && " (restrito)"}</p>
                <p className="text-stone-600">{SOURCES[f.source_type]}{f.event_date && ` · ${date(f.event_date)}`} · confiança {CONFIDENCE[f.confidence]}
                  {` · atualizado em ${date(f.updated_at, workspace.timezone)}`}{f.skill && f.author_id && ` · Skill ${f.skill}`}{f.expires_on && ` · vale até ${date(f.expires_on)}`}
                  {` · autor: ${f.author_id ? authors.get(f.author_id) ?? "ex-integrante" : f.skill ? `Skill ${f.skill}` : "sistema"}`}
                  {f.source_id && ` · id da fonte: ${f.source_id}`}
                  {f.source_url && <> · <a className="underline" href={f.source_url} target="_blank" rel="noreferrer">fonte</a></>}</p>
                {f.status !== "outdated" && !off && (
                  <details><summary className="cursor-pointer">Corrigir</summary>
                    <form action={fixFact} className="mt-1 flex gap-2">{company}<input type="hidden" name="id" value={f.id} />
                      <input className={inputCls} name="value" defaultValue={f.value} required maxLength={500} aria-label="Valor correto" />
                      <button className={ghostCls}>Salvar</button></form></details>
                )}
                {manager && <form action={removeFact}>{company}<input type="hidden" name="id" value={f.id} /><button className="py-1 underline">Excluir</button></form>}
              </li>))}</ul>
          )}
        </Card>
        <Card title="Registrar informação">
          {off || m.unavailable ? <p className="text-sm">Indisponível.</p> : (
            <form action={createFact} className="grid gap-3">
              {company}
              <Field label="Tipo"><select className={inputCls} name="kind">{options(KINDS)}</select></Field>
              <Field label="Assunto (ex.: cor, prazo, preço)"><input className={inputCls} name="key" required maxLength={80} /></Field>
              <Field label="O que foi registrado"><input className={inputCls} name="value" required maxLength={500} /></Field>
              <Field label="Fonte"><select className={inputCls} name="source_type">{options(SOURCES)}</select></Field>
              <Field label="Id na fonte (pedido, conversa, documento)"><input className={inputCls} name="source_id" maxLength={120} /></Field>
              <Field label="Link da fonte"><input className={inputCls} name="source_url" /></Field>
              <Field label="Data do acontecimento"><input className={inputCls} name="event_date" type="date" /></Field>
              <Field label="Confiança"><select className={inputCls} name="confidence" defaultValue="medium">{options(CONFIDENCE)}</select></Field>
              <Field label="Vale até"><input className={inputCls} name="expires_on" type="date" /></Field>
              <Field label="Sobre qual contato (se for sobre uma pessoa)"><select className={inputCls} name="contact_id">
                <option value="">A empresa</option>{m.contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
              {manager && <Field label="Sensibilidade"><select className={inputCls} name="sensitivity">
                <option value="normal">Normal</option><option value="restricted">Restrita à gestão (não vai para agentes)</option></select></Field>}
              <button className={buttonCls}>Registrar</button>
            </form>
          )}
          {manager && !m.unavailable && (
            <div className="mt-3 flex flex-wrap gap-2">
              {toggle("company", m.disabled.company, "desta empresa")}
              {toggle("workspace", m.disabled.workspace, "em toda a operação")}
            </div>
          )}
        </Card>
        <Card title="Linha do tempo">
          {!m.timeline.length ? <Empty>Sem registros.</Empty> : (
            <ul className="space-y-1 text-sm">{m.timeline.map((t, i) => (
              <li key={i}>{t.at ? date(t.at) : "sem data"} · {t.href ? <a className="underline" href={t.href}>{t.label}</a> : t.label}</li>))}</ul>
          )}
        </Card>
      </div>
    </>
  );
}
