import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { likeTerm, PAGE_SIZE, pageOf } from "@/modules/sales/db";
import { changesOf, CLOSING_MARK, daysLeft, ELIGIBILITY, KINDS, STATUSES } from "@/modules/tenders/rules";
import { ALERT_DAYS, loadTerms } from "@/modules/tenders/service";
import { saveTerms, searchFollowups, searchNow } from "./actions";

type Params = { q?: string; situacao?: string; tipo?: string; p?: string; ok?: string; erro?: string };

export default async function Licitacoes({ searchParams }: { searchParams: Promise<Params> }) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const page = pageOf(sp.p);
  const manager = role === "owner" || role === "commercial_manager";
  let query = supabase.from("public_tenders").select("id,kind,agency,object,city,closes_at,estimated_cents,status,eligibility,changes")
    .eq("workspace_id", workspace.id).order("closes_at", { ascending: true, nullsFirst: false }).order("id");
  if (sp.situacao && sp.situacao in STATUSES) query = query.eq("status", sp.situacao);
  else query = query.neq("status", "discarded");
  if (sp.tipo && sp.tipo in KINDS) query = query.eq("kind", sp.tipo);
  if (sp.q) query = query.or(`object.ilike.${likeTerm(sp.q)},agency.ilike.${likeTerm(sp.q)},city.ilike.${likeTerm(sp.q)}`);
  const [{ data, error }, terms] = await Promise.all([
    query.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    // agent_memory só é legível pela gestão.
    manager ? loadTerms(supabase, workspace.id) : Promise.resolve([] as string[]),
  ]);
  if (error) throw new Error(error.message);
  const list = (data ?? []).slice(0, PAGE_SIZE);

  return (
    <>
      <PageHeader title="Compras públicas" hint="Fonte: PNCP. Editais, atas e contratos de São Paulo e PCA dos órgãos acompanhados. O Radar não envia proposta, lance nem inscrição.">
        {manager && <form action={searchNow}><button className={buttonCls}>Buscar editais agora</button></form>}
        {manager && <form action={searchFollowups}><button className={ghostCls}>Buscar PCA, atas e contratos</button></form>}
      </PageHeader>
      <Flash params={sp} />
      {manager && (
        <div className="mb-4">
          <Card title="Termos procurados no objeto">
            <form action={saveTerms} className="grid gap-2">
              <Field label="Separados por vírgula"><textarea className={inputCls} name="terms" rows={2} defaultValue={terms.join(", ")} /></Field>
              <div><button className={ghostCls}>Salvar termos</button></div>
            </form>
            <p className="mt-2 text-sm text-stone-600">
              A busca diária fica desligada até o agente “Compras públicas” ser ativado em <Link className="underline" href="/agentes">Agentes</Link>.
            </p>
          </Card>
        </div>
      )}
      <form className="mb-4 flex flex-wrap gap-2">
        <input className={`${inputCls} max-w-64`} name="q" defaultValue={sp.q} placeholder="Órgão, objeto ou cidade" aria-label="Buscar" />
        <select className={`${inputCls} max-w-48`} name="situacao" defaultValue={sp.situacao ?? ""} aria-label="Situação">
          <option value="">Todas menos descartadas</option>{Object.entries(STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className={`${inputCls} max-w-56`} name="tipo" defaultValue={sp.tipo ?? ""} aria-label="Tipo">
          <option value="">Todos os tipos</option>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!list.length ? <Empty>Nenhum registro encontrado.</Empty> : (
        <Table head={["Órgão e objeto", "Encerra", "Estimativa", "Situação"]}>
          {list.map((t) => {
            const left = daysLeft(t.closes_at);
            return (
              <tr key={t.id}>
                <td><Link className="font-medium underline" href={`/licitacoes/${t.id}`}>{t.agency}</Link>
{" "}<Badge>{KINDS[t.kind as keyof typeof KINDS]}</Badge>
                  <span className="block max-w-xl text-stone-600">{t.object.slice(0, 180)}{t.object.length > 180 ? "…" : ""}</span>
                  <span className="text-xs text-stone-500">{t.city ?? "cidade não informada"}</span></td>
                <td>{t.closes_at ? date(t.closes_at, workspace.timezone) : "não informado"}{" "}
                  {left !== null && left < 0 && <Badge>Encerrado</Badge>}
                  {left !== null && left >= 0 && left <= ALERT_DAYS && <Badge tone="warn">Fecha em {left} dia(s)</Badge>}</td>
                <td>{t.estimated_cents == null ? "não informado" : brl(Number(t.estimated_cents))}</td>
                <td>{STATUSES[t.status as keyof typeof STATUSES]}
                  <span className="block text-xs text-stone-500">{ELIGIBILITY[t.eligibility as keyof typeof ELIGIBILITY]}</span>
                  {changesOf(t.changes).some((c) => c.field !== CLOSING_MARK) && <Badge tone="warn">Alterado</Badge>}</td>
              </tr>
            );
          })}
        </Table>
      )}
      <Pagination page={page} hasNext={(data?.length ?? 0) > PAGE_SIZE}
        base={`/licitacoes?q=${encodeURIComponent(sp.q ?? "")}&situacao=${encodeURIComponent(sp.situacao ?? "")}&tipo=${encodeURIComponent(sp.tipo ?? "")}`} />
    </>
  );
}
