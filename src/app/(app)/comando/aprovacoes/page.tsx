import Link from "next/link";
import { buttonCls, Empty, Flash, ghostCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { describeApproval, loadLookups } from "@/modules/agents/approval-view";
import { rejectionReasons } from "@/modules/agents/rejection";
import { PAGE_SIZE, pageNumber } from "@/modules/crm/util";
import { APPROVAL_COLUMNS, ApprovalItem, type Approval } from "../approval";

const FILTERS = { pending: "Pendentes", approved: "Aprovadas", rejected: "Reprovadas", revoked: "Revogadas", used: "Utilizadas" } as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ status?: string; p?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const status = (Object.keys(FILTERS) as (keyof typeof FILTERS)[]).find((s) => s === params.status) ?? "pending";
  const page = pageNumber(params.p);
  const { data, error } = await supabase.from("approvals").select(APPROVAL_COLUMNS)
    .eq("workspace_id", workspace.id).eq("status", status).order("created_at", { ascending: false }).order("id")
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (error) throw new Error(error.message);
  const rows = data as Approval[];
  const [lookups, rejections] = await Promise.all([
    loadLookups(supabase, workspace.id, rows),
    // Quem vê o pedido (ids já filtrados pelo RLS) vê o motivo; a auditoria em si só o proprietário lê.
    rejectionReasons(adminClient(), workspace.id, status === "rejected" ? rows.map((a) => a.id) : []),
  ]);

  return (
    <>
      <PageHeader title="Aprovações" hint="Conteúdo, valor e prazo exatos de cada autorização">
        <Link className={ghostCls} href="/comando">Voltar à central</Link>
      </PageHeader>
      <Flash params={params} />
      <nav aria-label="Situação das aprovações" className="mb-4 flex flex-wrap gap-2">
        {Object.entries(FILTERS).map(([key, label]) => (
          <Link key={key} href={`/comando/aprovacoes?status=${key}`} aria-current={key === status ? "page" : undefined}
            className={key === status ? buttonCls : ghostCls}>{label}</Link>
        ))}
      </nav>
      {!rows.length ? <Empty>Nenhuma aprovação nesta situação.</Empty> : (
        <ul className="space-y-2">
          {rows.slice(0, PAGE_SIZE).map((a) => (
            <ApprovalItem key={a.id} a={a} view={describeApproval(a, lookups)} rejection={rejections.get(a.id)} timeZone={workspace.timezone} canDecide={role === "owner"} from="aprovacoes" />
          ))}
        </ul>
      )}
      <Pagination page={page} hasNext={rows.length > PAGE_SIZE} base={`/comando/aprovacoes?status=${status}`} />
    </>
  );
}
