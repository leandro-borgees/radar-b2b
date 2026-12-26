import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { MemoryContext } from "@/components/memory-context";
import { requireContext } from "@/lib/auth";
import { memoryForCompanies } from "@/modules/companies/memory-context";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { PAGE_SIZE, pageNumber, searchTerm } from "@/modules/crm/util";
import { fetchAll, chunks } from "@/modules/reports/fetch";
import { KIND_LABEL, lossReview, recurringRevenue, reminders, rfm, SATISFACTION, seasonality, SEGMENT_LABEL, STATUS_LABEL,
  type Kind, type Status } from "@/modules/retention/rules";
import { loadLost, loadPurchases } from "@/modules/retention/service";
import { refresh, saveReminders, setStatus } from "./actions";

type Action = { id: string; company_id: string | null; kind: Kind; due_on: string; title: string; message: string | null;
  basis: string; status: Status; outcome: string | null; revenue_cents: number | null };
type Query = { status?: string; tipo?: string; q?: string; p?: string; ok?: string; erro?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const status = (params.status && params.status in STATUS_LABEL ? params.status : "open") as Status;
  const kind = params.tipo && params.tipo in KIND_LABEL ? params.tipo : "";
  const q = searchTerm(params.q), page = pageNumber(params.p), day = today(workspace.timezone);

  let list = supabase.from("retention_actions")
    .select("id,company_id,kind,due_on,title,message,basis,status,outcome,revenue_cents")
    .eq("workspace_id", workspace.id).eq("status", status);
  if (kind) list = list.eq("kind", kind);
  if (q) list = list.ilike("title", `%${q}%`);
  const { data, error } = await list.order("due_on").order("id").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (error) throw new Error(error.message);
  const rows = (data as Action[]).slice(0, PAGE_SIZE);

  const { purchases, merged, doubts } = await loadPurchases(supabase, workspace.id, workspace.timezone);
  const portfolio = rfm(purchases, day);
  const year = `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
  const recurring = recurringRevenue(purchases, year, day);
  const season = seasonality(purchases);
  const recorded = await fetchAll<{ revenue_cents: number | null }>((a, b) => supabase.from("retention_actions")
    .select("revenue_cents").eq("workspace_id", workspace.id).eq("status", "done").not("revenue_cents", "is", null).order("id").range(a, b));
  const actionRevenue = recorded.reduce((t, r) => t + Number(r.revenue_cents ?? 0), 0);

  const losses = lossReview(await loadLost(supabase, workspace.id, workspace.timezone));

  const names = new Map<string, string>();
  const ids = [...new Set([...rows.map((r) => r.company_id), ...portfolio.slice(0, 50).map((r) => r.companyId), ...doubts.slice(0, 20).map((d) => d.imported.companyId)].filter((x): x is string => !!x))];
  for (const part of chunks(ids)) {
    const res = await supabase.from("companies").select("id,name").eq("workspace_id", workspace.id).in("id", part);
    if (res.error) throw new Error(res.error.message);
    for (const c of res.data) names.set(c.id, c.name);
  }
  const days = reminders(workspace.commercial_rules);
  const money = (v: number | null) => (v === null ? "não informado" : brl(v));
  // Fatos e preferências vigentes das empresas da página, só para quem atende. Não entram na mensagem sugerida.
  const memory = await memoryForCompanies(supabase, workspace.id, rows.map((r) => r.company_id), "retention", day, 10);
  const base = `/carteira?status=${status}&tipo=${kind}&q=${encodeURIComponent(params.q ?? "")}`;

  return (
    <>
      <PageHeader title="Carteira e pós-venda" hint="Sugestões com base em pedidos e perdas registrados. Nada é enviado por esta tela.">
        <Link className={ghostCls} href="/carteira/feedback">Reputação e feedback</Link>
        <form action={refresh}><button className={buttonCls}>Atualizar sugestões</button></form>
      </PageHeader>
      <Flash params={params} />
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <Field label="Situação">
          <select name="status" defaultValue={status} className={inputCls}>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label="Tipo">
          <select name="tipo" defaultValue={kind} className={inputCls}>
            <option value="">Todos</option>
            {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label="Buscar"><input name="q" defaultValue={params.q} className={inputCls} /></Field>
        <button className={ghostCls}>Filtrar</button>
      </form>

      {!rows.length ? <Empty>Nenhuma ação nesta situação. Use &quot;Atualizar sugestões&quot; depois de registrar entregas, pedidos ou perdas.</Empty> : (
        <ul className="space-y-3">
          {rows.map((a) => (
            <li key={a.id}>
              <Card>
                <p className="flex flex-wrap items-center gap-2">
                  <Badge>{KIND_LABEL[a.kind]}</Badge>
                  <Badge tone={a.status === "blocked" ? "bad" : a.status === "open" && a.due_on <= day ? "warn" : "neutral"}>
                    {a.status === "blocked" ? "Bloqueada por descadastro" : `para ${date(a.due_on)}`}
                  </Badge>
                  {a.company_id && <Link className="text-sm underline" href={`/reativacao/${a.company_id}`}>{names.get(a.company_id) ?? "Empresa"}</Link>}
                </p>
                <h2 className="mt-1 font-medium">{a.title}</h2>
                <p className="text-sm text-stone-600">{a.basis}</p>
                {memory.has(a.company_id ?? "") && <details className="mt-1 text-sm"><summary>Memória da empresa</summary><MemoryContext memory={memory.get(a.company_id!)} /></details>}
                {a.message && a.status === "open" && <p className="mt-1 text-sm">Sugestão de texto: {a.message}</p>}
                {a.outcome && <p className="mt-1 text-sm">Resultado: {a.outcome}</p>}
                {a.revenue_cents !== null && <p className="text-sm">Receita registrada: {brl(Number(a.revenue_cents))}</p>}
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  {a.status === "open" && (
                    <form action={setStatus} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="id" value={a.id} /><input type="hidden" name="status" value="done" />
                      {a.kind === "satisfaction" ? (
                        <select name="outcome" aria-label="Resposta do cliente" className={inputCls} required>
                          {SATISFACTION.map((s) => <option key={s}>{s}</option>)}
                        </select>
                      ) : <input name="outcome" aria-label="Resultado" placeholder="Resultado" className={inputCls} />}
                      <input name="revenue" inputMode="decimal" aria-label="Receita gerada em reais" placeholder="Receita (R$), se houver" className={inputCls} />
                      <button className={buttonCls}>Concluir</button>
                    </form>
                  )}
                  {(a.status === "open" || a.status === "blocked") ? (
                    <form action={setStatus}>
                      <input type="hidden" name="id" value={a.id} /><input type="hidden" name="status" value="dismissed" />
                      <button className={ghostCls}>Descartar</button>
                    </form>
                  ) : (
                    <form action={setStatus}>
                      <input type="hidden" name="id" value={a.id} /><input type="hidden" name="status" value="open" />
                      <button className={ghostCls}>Reabrir</button>
                    </form>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} hasNext={data.length > PAGE_SIZE} base={base} />

      <div className="mt-6 space-y-4">
        <Card title="Receita recorrente (últimos 12 meses)">
          <p className="text-sm">
            {recurring.totalCents ? `${brl(recurring.repeatCents)} de ${brl(recurring.totalCents)} vieram de compras repetidas.` : "Sem valores de compra no período."}
            {recurring.missing > 0 && ` ${recurring.missing} compras sem valor ficaram fora.`}
          </p>
          <p className="text-sm">Receita anotada nas ações concluídas (todo o período): {brl(actionRevenue)}. Não somar ao valor acima: pode ser a mesma venda.</p>
        </Card>
        {(merged > 0 || doubts.length > 0) && (
          <Card title="Pedidos importados e entregas do Radar">
            {merged > 0 && <p className="text-sm">Pedidos importados idênticos a uma entrega do Radar (contados uma vez só): {merged}.</p>}
            {doubts.length > 0 && (
              <>
                <p className="mb-2 text-sm"><Badge tone="warn">Conferir</Badge> {doubts.length} par(es) parecidos podem ser a mesma venda.
                  Os dois seguem somados nos números desta tela.</p>
                <ul className="space-y-1 text-sm">{doubts.slice(0, 20).map((d, n) => (
                  <li key={n}>
                    <Link className="underline" href={`/reativacao/${d.imported.companyId}`}>{names.get(d.imported.companyId) ?? "Empresa"}</Link>
                    : importado “{d.imported.item}” em {date(d.imported.on)} ({money(d.imported.amountCents)}) e entrega
                    “{d.delivered.items.join(", ")}” em {date(d.delivered.deliveredOn)} ({money(d.delivered.amountCents)}).
                  </li>
                ))}</ul>
                {doubts.length > 20 && <p className="mt-1 text-xs text-stone-600">Mostrando 20 de {doubts.length}.</p>}
              </>
            )}
          </Card>
        )}
        <Card title="Carteira por recência, frequência, valor e margem">
          {!portfolio.length ? <Empty>Sem pedidos registrados. Importe o histórico em Reativação.</Empty> : (
            <Table head={["Empresa", "Segmento", "Última compra", "Datas de compra", "Valor", "Margem conhecida"]}>
              {portfolio.slice(0, 50).map((c) => (
                <tr key={c.companyId}>
                  <td><Link className="underline" href={`/reativacao/${c.companyId}`}>{names.get(c.companyId) ?? "Empresa"}</Link></td>
                  <td>{SEGMENT_LABEL[c.segment]}</td><td>há {c.recencyDays} dias</td><td>{c.frequency}</td>
                  <td>{money(c.valueCents)}{c.missingValue > 0 && c.valueCents !== null ? " (parcial)" : ""}</td>
                  <td>{money(c.marginCents)}{c.missingMargin > 0 && c.marginCents !== null ? " (parcial)" : ""}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        <Card title="Perdidas por motivo">
          {!losses.length ? <Empty>Nenhuma oportunidade perdida registrada.</Empty> : (
            <Table head={["Motivo", "Perdidas", "Com sinal novo", "Caminho"]}>
              {losses.slice(0, 20).map((l) => <tr key={l.reason}><td>{l.reason}</td><td>{l.count}</td><td>{l.withSignal}</td>
                <td>{l.manual ? <Badge tone="warn">{l.how}</Badge> : l.how}</td></tr>)}
            </Table>
          )}
        </Card>
        <Card title="Demanda sazonal">
          {season === null ? <p className="text-sm">Base insuficiente: são necessários pelo menos 12 meses de histórico.</p>
            : !season.length ? <p className="text-sm">Nenhum mês com pelo menos 3 compras.</p> : (
              <Table head={["Mês", "Compras", "Anos com compra"]}>
                {season.map((m) => <tr key={m.month}><td>{String(m.month).padStart(2, "0")}</td><td>{m.purchases}</td><td>{m.years}</td></tr>)}
              </Table>
            )}
          <p className="mt-2 text-xs text-stone-600">Frequência histórica, não previsão de venda.</p>
        </Card>
        {role === "owner" && (
          <Card title="Lembretes de pós-venda">
            <form action={saveReminders} className="flex flex-wrap items-end gap-2">
              <Field label="Satisfação (dias após a entrega)"><input type="number" name="satisfaction" min={1} max={180} defaultValue={days.satisfactionDays} className={inputCls} /></Field>
              <Field label="Avaliação e indicação (dias)"><input type="number" name="review" min={1} max={180} defaultValue={days.reviewDays} className={inputCls} /></Field>
              <button className={ghostCls}>Salvar</button>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
