import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date, today } from "@/lib/format";
import { UNAVAILABLE } from "@/modules/marketing/brand";
import { CATEGORIES, SENTIMENT, SOURCES, STATUS, URGENCY } from "@/modules/reputation/rules";
import { loadInbox, patterns } from "@/modules/reputation/service";
import { addAction, importAction, surveyAction } from "./actions";

const ROLES = ["owner", "commercial_manager", "sales"] as const;

export default async function Inbox({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; status?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace } = await requireContext(ROLES);
  const status = params.status && params.status in STATUS ? params.status : undefined;
  const { available, rows } = await loadInbox(supabase, workspace.id, status);
  const { data: products } = await supabase.from("products").select("id,name").eq("workspace_id", workspace.id).order("name").limit(500);
  const alerts = available ? await patterns(supabase, workspace.id, today(workspace.timezone)) : [];
  const source = <Field label="Fonte"><select name="source" className={inputCls}>{Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>;
  const consent = <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="authorized" required /> A origem é minha e tenho autorização para registrar</label>;
  return (
    <>
      <PageHeader title="Reputação e feedback" hint="Registro manual, CSV de fontes próprias ou avaliações do Perfil da Empresa conectado. Resposta só sai com autorização.">
        <Link className={ghostCls} href="/carteira/feedback/relatorio">Relatório</Link>
        <Link className={ghostCls} href="/carteira">Voltar</Link>
      </PageHeader>
      <Flash params={params} />
      {!available ? <p role="alert" className="text-sm">{UNAVAILABLE}</p> : (
        <>
          {!!alerts.length && (
            <p role="alert" className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
              Repetições em 90 dias (causa possível, a apurar): {alerts.map((a) => `${CATEGORIES[a.category]} (${a.count})`).join(", ")}.
            </p>
          )}
          <form action={surveyAction} className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <button className={ghostCls}>Preparar pesquisas pós-venda</button>
            <span>Cria rascunhos para pedidos entregues. O envio é feito por uma pessoa em <Link className="underline" href="/cadencias">Cadências</Link>; registre a resposta aqui como &quot;{SOURCES.own_survey}&quot;.</span>
          </form>
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Registrar">
              <form action={addAction} className="grid gap-3">
                {source}
                <Field label="Data"><input name="received_on" type="date" required max={today(workspace.timezone)} className={inputCls} /></Field>
                <Field label="Nota de 1 a 5 (se houver)"><input name="rating" type="number" min={1} max={5} className={inputCls} /></Field>
                <Field label="Autor como informado (opcional)"><input name="author" maxLength={160} className={inputCls} /></Field>
                <Field label="E-mail do contato, para vincular (opcional)"><input name="email" type="email" className={inputCls} /></Field>
                <Field label="Código do pedido no funil (opcional)"><input name="order_id" maxLength={40} className={inputCls} /></Field>
                <Field label="Produto (se souber)"><select name="product_id" className={inputCls}><option value="">Sem produto</option>
                  {products?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
                <Field label="Texto"><textarea name="body" required rows={4} maxLength={4000} className={inputCls} /></Field>
                {consent}
                <div><button className={buttonCls}>Registrar</button></div>
              </form>
            </Card>
            <Card title="Importar CSV">
              <form action={importAction} className="grid gap-3">
                {source}
                <Field label="Arquivo (colunas Data e Texto; opcionais Nota, Cliente, ID, Email, Telefone, Pedido)">
                  <input name="file" type="file" accept=".csv,text/csv" required className={inputCls} /></Field>
                {consent}
                <div><button className={buttonCls}>Importar</button></div>
              </form>
            </Card>
          </div>
          <form className="mb-3 mt-6 flex gap-2">
            <select aria-label="Situação" name="status" defaultValue={status ?? ""} className={inputCls}><option value="">Todas</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <button className={ghostCls}>Filtrar</button>
          </form>
          {rows.length ? (
            <Table head={["Data", "Feedback", "Categoria (inferência)", "Urgência", "Situação"]}>
              {rows.map((f) => (
                <tr key={f.id}>
                  <td>{date(String(f.received_on).slice(0, 10))}</td>
                  <td><Link className="underline" href={`/carteira/feedback/${f.id}`}>{f.body.slice(0, 80)}</Link>{f.rating ? ` · nota ${f.rating}` : ""}</td>
                  <td>{CATEGORIES[f.category]} · {SENTIMENT[f.sentiment]}</td>
                  <td><Badge tone={f.urgency === "high" ? "bad" : f.urgency === "medium" ? "warn" : "neutral"}>{URGENCY[f.urgency]}</Badge></td>
                  <td>{STATUS[f.status]}{f.due_at && f.status !== "resolved" && new Date(f.due_at) < new Date() ? " · prazo vencido" : ""}</td>
                </tr>
              ))}
            </Table>
          ) : <Empty>Nenhum feedback.</Empty>}
        </>
      )}
    </>
  );
}
