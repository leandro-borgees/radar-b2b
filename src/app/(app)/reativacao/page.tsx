import Link from "next/link";
import { Badge, buttonCls, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { fetchAll } from "@/modules/reports/fetch";
import { addDays, buildQueue, PERMISSION_LABEL, REASON_LABEL, type ReasonKind } from "@/modules/reactivation/queue";
import { describeItem, loadOrders } from "@/modules/reactivation/service";

type Search = { q?: string; motivo?: string; janela?: string; p?: string; ok?: string; erro?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const ws = workspace.id, now = today(workspace.timezone);
  const companies = await fetchAll<{ id: string; name: string }>((a, b) =>
    supabase.from("companies").select("id,name").eq("workspace_id", ws).order("id").range(a, b));
  const names = new Map(companies.map((c) => [c.id, c.name]));
  const term = (params.q ?? "").toLowerCase(), all = params.janela === "todas", page = Math.max(1, Number(params.p) || 1);
  const list = buildQueue(await loadOrders(supabase, ws)).filter((i) =>
    (all || i.suggestedOn <= addDays(now, 60)) && (!params.motivo || i.kind === params.motivo) &&
    (!term || `${names.get(i.companyId)} ${i.reason}`.toLowerCase().includes(term)));
  const admin = adminClient();
  const rows = await Promise.all(list.slice((page - 1) * 20, page * 20)
    .map(async (i) => ({ ...i, info: await describeItem(supabase, admin, ws, i) })));
  const base = `/reativacao?${new URLSearchParams({ q: params.q ?? "", motivo: params.motivo ?? "", janela: params.janela ?? "" })}`;
  return (
    <>
      <PageHeader title="Clientes para reativar" hint="Sugestões a partir do histórico de pedidos. Nada é enviado por esta tela.">
        <div className="flex gap-2">
          <Link className={ghostCls} href="/reativacao/assistente">Assistente de texto</Link>
          {role !== "sales" && <Link className={buttonCls} href="/reativacao/importar">Importar CSV</Link>}
        </div>
      </PageHeader>
      <Flash params={params} />
      <form className="mb-4 grid gap-2 md:grid-cols-4">
        <input className={inputCls} name="q" defaultValue={params.q} placeholder="Buscar empresa ou item" aria-label="Buscar" />
        <select className={inputCls} name="motivo" defaultValue={params.motivo} aria-label="Motivo">
          <option value="">Todos os motivos</option>
          {(Object.keys(REASON_LABEL) as ReasonKind[]).map((k) => <option key={k} value={k}>{REASON_LABEL[k]}</option>)}
        </select>
        <select className={inputCls} name="janela" defaultValue={params.janela} aria-label="Prazo">
          <option value="">Vencidas e próximos 60 dias</option><option value="todas">Todas as datas</option>
        </select>
        <button className={buttonCls}>Filtrar</button>
      </form>
      {!rows.length ? <Empty>Nenhum cliente nesta seleção. Importe pedidos anteriores para montar a fila.</Empty> : (
        <Table head={["Empresa", "Motivo", "Abordar em", "Canal", ""]}>
          {rows.map((r) => (
            <tr key={r.companyId}>
              <td>{r.info.companyName}<br /><span className="text-xs text-stone-600">{r.info.contact?.name ?? "sem contato"}</span></td>
              <td><Badge>{REASON_LABEL[r.kind]}</Badge> {r.reason}</td>
              <td>{date(r.suggestedOn)} {r.suggestedOn < now && <Badge tone="warn">vencida</Badge>}</td>
              <td>
                <Badge tone={r.info.automation ? "good" : r.info.manual ? "warn" : "bad"}>{r.info.why ?? "Automação permitida"}</Badge>
                <br /><span className="text-xs text-stone-600">WhatsApp: {PERMISSION_LABEL[r.info.contact?.whatsapp_permission ?? "unknown"]}</span>
              </td>
              <td><Link className={ghostCls} href={`/reativacao/${r.companyId}`}>Abrir</Link></td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={list.length > page * 20} base={base} />
    </>
  );
}
