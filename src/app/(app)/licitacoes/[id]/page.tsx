import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import {
  CATEGORIES, changesOf, CLOSING_MARK, documentsOf, ELIGIBILITY, FIELD_LABEL, isNotice, KINDS, requirementsOf, STATUSES, type Item,
} from "@/modules/tenders/rules";
import { addRequirement, makeOpportunity, refresh, setStatus, summarize } from "../actions";

export default async function Edital({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }>;
}) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { id } = await params;
  const sp = await searchParams;
  const { data: t } = await supabase.from("public_tenders").select("*").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!t) notFound();
  const items = (Array.isArray(t.items) ? t.items : []) as Item[];
  const docs = documentsOf(t.requirements), requirements = requirementsOf(t.requirements);
  const changes = changesOf(t.changes).filter((c) => c.field !== CLOSING_MARK).reverse();
  const notice = isNotice(t.kind);
  const hidden = <input type="hidden" name="id" value={t.id} />;
  const money = (v: unknown) => (v == null ? "não informado" : brl(Number(v)));
  const show = (field: string, v: string | null) =>
    v == null ? "não informado" : field === "closes_at" ? date(v, workspace.timezone) : field === "estimated_cents" ? money(v) : v;

  return (
    <>
      <PageHeader title={t.agency} hint={`${KINDS[t.kind as keyof typeof KINDS]} · PNCP ${t.external_id}`}>
        <Link className={ghostCls} href="/licitacoes">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <div className="grid gap-4">
        <Card title="Publicação">
          <p className="mb-2 text-sm">{t.object}</p>
          <p className="text-sm text-stone-700">{t.city ?? "cidade não informada"}/{t.state ?? "—"} · publicado em {t.published_on ? date(t.published_on) : "não informado"} ·
            {notice && <>encerra {t.closes_at ? date(t.closes_at, workspace.timezone) : "não informado"} · </>}{t.kind === "contrato" ? "valor do contrato" : "estimativa pública"} {money(t.estimated_cents)}</p>
          {t.unknowns.length > 0 && <p className="mt-2 text-sm"><Badge tone="warn">Desconhecido</Badge> {t.unknowns.join(", ")}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <a className={ghostCls} href={t.url} target="_blank" rel="noreferrer">Abrir no PNCP</a>
            {notice && <form action={refresh}>{hidden}<button className={ghostCls}>Atualizar itens e documentos</button></form>}
            {t.opportunity_id
              ? <Link className={buttonCls} href={`/funil/${t.opportunity_id}`}>Ver oportunidade</Link>
              : <form action={makeOpportunity}>{hidden}<button className={buttonCls}>Virar oportunidade</button></form>}
          </div>
        </Card>
        <Card title="Itens">
          {!items.length ? <Empty>{notice ? "Não carregados. Use “Atualizar itens e documentos”." : "Não informados nesta consulta. Veja no PNCP."}</Empty> : (
            <Table head={["Nº", "Descrição", "Quantidade", "Estimativa"]}>
              {items.map((i, n) => (
                <tr key={n}><td>{i.number ?? "—"}</td><td>{i.description}</td>
                  <td>{i.quantity ?? "não informado"} {i.unit}</td><td>{i.confidential ? "sigiloso" : money(i.total_cents)}</td></tr>
              ))}
            </Table>
          )}
        </Card>
        <Card title="Documentos">
          {!docs.length ? <Empty>Nenhum documento carregado.</Empty> : (
            <ul className="text-sm">{docs.map((d) => <li key={d.url}><a className="underline" href={d.url} target="_blank" rel="noreferrer">{d.title}</a> {d.kind}</li>)}</ul>
          )}
        </Card>
        <Card title="Requisitos, entrega e riscos">
          {t.summary && <p className="mb-3 whitespace-pre-line text-sm"><Badge tone="warn">Resumo por IA, conferir no documento</Badge> {t.summary}</p>}
          {!requirements.length ? <Empty>Nenhum requisito registrado: trate como desconhecidos.</Empty> : (
            <ul className="space-y-2 text-sm">{requirements.map((r, n) => (
              <li key={n}><strong>{CATEGORIES[r.category]}:</strong> {r.text}
                <span className="block text-xs text-stone-500">Referência: {r.ref} · {r.by === "ai" ? "extraído por IA" : "registrado por pessoa"}{r.quote ? ` · “${r.quote}”` : ""}</span></li>
            ))}</ul>
          )}
          <form action={addRequirement} className="mt-4 grid gap-2 sm:grid-cols-4">{hidden}
            <Field label="Tipo"><select className={inputCls} name="category">{Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <div className="sm:col-span-2"><Field label="Requisito"><input className={inputCls} name="text" required /></Field></div>
            <Field label="Documento e página/item"><input className={inputCls} name="ref" required /></Field>
            <div className="sm:col-span-4"><button className={ghostCls}>Registrar requisito</button></div>
          </form>
          <form action={summarize} className="mt-4 grid gap-2">{hidden}
            <Field label="Trecho do edital para a IA (opcional; os PDFs não são lidos automaticamente)"><textarea className={inputCls} name="excerpt" rows={4} maxLength={7000} /></Field>
            <Field label="Documento de onde veio o trecho"><input className={inputCls} name="document" list="documentos" /></Field>
            <datalist id="documentos">{docs.map((d) => <option key={d.url} value={d.title} />)}</datalist>
            <div><button className={ghostCls}>Resumir com IA</button></div>
          </form>
        </Card>
        <Card title="Acompanhamento">
          <form action={setStatus} className="grid gap-2 sm:grid-cols-2">{hidden}
            <Field label="Situação"><select className={inputCls} name="status" defaultValue={t.status}>{Object.entries(STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Elegibilidade"><select className={inputCls} name="eligibility" defaultValue={t.eligibility}>{Object.entries(ELIGIBILITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <div className="sm:col-span-2"><Field label="O que foi conferido (obrigatório para “verificada”)"><textarea className={inputCls} name="note" rows={2} /></Field></div>
            <div><button className={buttonCls}>Salvar</button></div>
          </form>
        </Card>
        {changes.length > 0 && (
          <Card title="Alterações detectadas">
            <ul className="text-sm">{changes.map((c, n) => (
              <li key={n}>{date(c.at, workspace.timezone)}: {FIELD_LABEL[c.field] ?? c.field}, de {show(c.field, c.before)} para {show(c.field, c.after)}</li>
            ))}</ul>
          </Card>
        )}
      </div>
    </>
  );
}
