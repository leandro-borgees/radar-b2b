import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { KINDS, ORIGINS, originStats, POTENTIALS, REVIEW_PREFIX, STATUSES } from "@/modules/partnerships/rules";
import { fetchAll } from "@/modules/reports/fetch";
import { suggestPartners } from "@/modules/partnerships/service";
import { likeTerm, PAGE_SIZE, pageOf } from "@/modules/sales/db";
import { createPartner, register } from "./actions";

type Params = { q?: string; tipo?: string; situacao?: string; buscar?: string; p?: string; ok?: string; erro?: string };

export default async function Parceiros({ searchParams }: { searchParams: Promise<Params> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const page = pageOf(sp.p);
  let query = supabase.from("partnerships").select("id,name,kind,area,potential,recurring,status,next_action,evidence")
    .eq("workspace_id", workspace.id).order("name").order("id");
  if (sp.tipo && sp.tipo in KINDS) query = query.eq("kind", sp.tipo);
  if (sp.situacao && sp.situacao in STATUSES) query = query.eq("status", sp.situacao);
  if (sp.q) query = query.ilike("name", likeTerm(sp.q));
  const [{ data, error }, suggestions] = await Promise.all([
    query.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    sp.buscar ? suggestPartners(supabase, workspace.id) : Promise.resolve(null),
  ]);
  if (error) throw new Error(error.message);
  const list = (data ?? []).slice(0, PAGE_SIZE);

  const [partners, referrals, wonOpps] = await Promise.all([
    fetchAll<{ id: string; status: string; recurring: boolean | null; history: unknown }>((a, b) => supabase.from("partnerships")
      .select("id,status,recurring,history").eq("workspace_id", workspace.id).order("id").range(a, b)),
    fetchAll<{ partnership_id: string; opportunity_id: string }>((a, b) => supabase.from("partnership_referrals")
      .select("partnership_id,opportunity_id").eq("workspace_id", workspace.id).order("id").range(a, b)),
    fetchAll<{ id: string }>((a, b) => supabase.from("opportunities").select("id")
      .eq("workspace_id", workspace.id).not("won_at", "is", null).order("id").range(a, b)),
  ]);
  const won = new Set(wonOpps.map((o) => o.id));
  const origins = originStats(partners, referrals.map((r) => ({ partnership_id: r.partnership_id, won: won.has(r.opportunity_id) })));

  return (
    <>
      <PageHeader title="Parcerias" hint="Quem pode indicar ou revender com recorrência. Nenhum acordo ou comissão é assumido automaticamente.">
        <Link className={buttonCls} href="/parceiros?buscar=1">Procurar na base de empresas</Link>
      </PageHeader>
      <Flash params={sp} />
      {suggestions && (
        <div className="mb-4">
          <Card title="Sugestões pelo CNAE, segmento ou nome">
            {!suggestions.length ? <Empty>Nenhuma empresa da base indica um novo parceiro.</Empty> : (
              <ul className="divide-y divide-stone-100 text-sm">{suggestions.map((s) => (
                <li key={s.company.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span><Link className="underline" href={`/empresas/${s.company.id}`}>{s.company.name}</Link> · {KINDS[s.kind]}
                    <span className="block text-xs text-stone-500">{s.evidence}</span></span>
                  <form action={register}><input type="hidden" name="company_id" value={s.company.id} /><button className={ghostCls}>Registrar como prospecto</button></form>
                </li>
              ))}</ul>
            )}
          </Card>
        </div>
      )}
      {origins.length > 0 && (
        <div className="mb-4">
          <Card title="Resultado por origem">
            <Table head={["Origem", "Parceiros", "Ativos", "Recorrentes", "Indicações", "Ganhas"]}>
              {origins.map((o) => <tr key={o.origin}><td>{ORIGINS[o.origin]}</td><td>{o.total}</td><td>{o.active}</td>
                <td>{o.recurring}</td><td>{o.referrals}</td><td>{o.won}</td></tr>)}
            </Table>
          </Card>
        </div>
      )}
      <details className="mb-4">
        <summary className="cursor-pointer text-sm font-medium">Cadastrar parceiro manualmente</summary>
        <form action={createPartner} className="mt-2 grid gap-2 sm:grid-cols-2">
          <Field label="Nome"><input className={inputCls} name="name" required /></Field>
          <Field label="Tipo"><select className={inputCls} name="kind">{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Evidência (como você soube)"><input className={inputCls} name="evidence" required /></Field>
          <Field label="Link da evidência (opcional)"><input className={inputCls} name="evidence_url" type="url" /></Field>
          <div><button className={buttonCls}>Cadastrar</button></div>
        </form>
      </details>
      <form className="mb-4 flex flex-wrap gap-2">
        <input className={`${inputCls} max-w-64`} name="q" defaultValue={sp.q} placeholder="Nome" aria-label="Buscar por nome" />
        <select className={`${inputCls} max-w-56`} name="tipo" defaultValue={sp.tipo ?? ""} aria-label="Tipo">
          <option value="">Todos os tipos</option>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className={`${inputCls} max-w-48`} name="situacao" defaultValue={sp.situacao ?? ""} aria-label="Situação">
          <option value="">Todas as situações</option>{Object.entries(STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!list.length ? <Empty>Nenhum parceiro registrado.</Empty> : (
        <Table head={["Parceiro", "Potencial", "Situação", "Próxima ação"]}>
          {list.map((p) => (
            <tr key={p.id}>
              <td><Link className="font-medium underline" href={`/parceiros/${p.id}`}>{p.name}</Link>
                <span className="block text-xs text-stone-500">{KINDS[p.kind as keyof typeof KINDS]}{p.area ? ` · ${p.area}` : ""}</span>
                {p.evidence?.startsWith(REVIEW_PREFIX) && <Badge tone="warn">A conferir</Badge>}</td>
              <td>{POTENTIALS[p.potential as keyof typeof POTENTIALS]} {p.recurring && <Badge tone="good">Recorrente</Badge>}</td>
              <td>{STATUSES[p.status as keyof typeof STATUSES]}</td>
              <td>{p.next_action ?? "não informado"}</td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={(data?.length ?? 0) > PAGE_SIZE}
        base={`/parceiros?q=${encodeURIComponent(sp.q ?? "")}&tipo=${encodeURIComponent(sp.tipo ?? "")}&situacao=${encodeURIComponent(sp.situacao ?? "")}`} />
    </>
  );
}
