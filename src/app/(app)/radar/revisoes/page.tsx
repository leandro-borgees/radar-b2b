import { buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { resolveReview } from "../actions";
import { Tabs } from "../parts";

const SIZE = 20;

export default async function Page({ searchParams }: { searchParams: Promise<{ p?: string; q?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const page = Math.max(1, Number(params.p) || 1);
  let query = supabase.from("match_reviews").select("id,incoming,companies(name,document,domain)")
    .eq("workspace_id", workspace.id).eq("status", "pending").order("created_at").order("id").range((page - 1) * SIZE, page * SIZE);
  if (params.q) query = query.ilike("incoming->>company", `%${params.q.replace(/[\\%_]/g, "\\$&")}%`);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (
    <>
      <PageHeader title="Revisões" hint="Nomes parecidos não são unidos sem confirmação" />
      <Tabs />
      <Flash params={params} />
      <form className="mb-4 flex gap-2">
        <input className={inputCls} name="q" defaultValue={params.q} placeholder="Buscar pelo nome recebido" aria-label="Buscar" />
        <button className={ghostCls}>Buscar</button>
      </form>
      {!data.length ? <Empty>Nada para revisar.</Empty> : (
        <div className="space-y-3">
          {data.slice(0, SIZE).map((r) => {
            const incoming = r.incoming as { company: string; document?: string; domain?: string };
            const found = r.companies as unknown as { name: string; document: string | null; domain: string | null } | null;
            return (
              <Card key={r.id}>
                <p className="text-sm"><strong>Recebido:</strong> {incoming.company} {incoming.document} {incoming.domain}</p>
                <p className="text-sm"><strong>Cadastro parecido:</strong> {found?.name} {found?.document} {found?.domain}</p>
                <form action={resolveReview} className="mt-2 flex flex-wrap gap-2">
                  <input type="hidden" name="id" value={r.id} />
                  <button className={buttonCls} name="decision" value="merged">É a mesma empresa</button>
                  <button className={ghostCls} name="decision" value="distinct">São distintas</button>
                </form>
              </Card>
            );
          })}
        </div>
      )}
      <Pagination page={page} hasNext={data.length > SIZE} base={`/radar/revisoes?${new URLSearchParams({ q: params.q ?? "" })}`} />
    </>
  );
}
