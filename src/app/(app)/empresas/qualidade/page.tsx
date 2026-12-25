import Link from "next/link";
import { Badge, Card, Empty, Flash, ghostCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { effectiveKind, effectiveStatus, KIND_LABEL, qualityMetrics, STATUS_LABEL, type CompanyFacts, type Status } from "@/modules/contacts/classify";
import { allContacts } from "@/modules/contacts/jobs";
import { VERDICTS } from "@/modules/contacts/review";
import { PAGE_SIZE, pageNumber } from "@/modules/crm/util";
import { fetchAll } from "@/modules/reports/fetch";
import { review } from "../actions";

const share = ({ n, total }: { n: number; total: number }) =>
  total ? `${Math.round((n / total) * 100)}% (${n} de ${total})` : "não informado (sem dados)";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const page = pageNumber(sp.p);
  const [companies, contacts] = await Promise.all([
    fetchAll<CompanyFacts & { name: string }>((a, b) => supabase.from("companies").select("id,name,domain,cnae,city")
      .eq("workspace_id", workspace.id).order("id").range(a, b)),
    allContacts(supabase, workspace.id),
  ]);
  const m = qualityMetrics(companies, contacts);
  const names = new Map(companies.map((c) => [c.id, c.name]));
  const status = sp.estado && sp.estado in STATUS_LABEL ? sp.estado as Status : "";
  // Amostra: achados automáticos ainda sem revisão, na ordem do identificador aleatório.
  const list = contacts.filter((c) => c.source.startsWith("Site:") && c.validation_level !== "human"
    && (!status || effectiveStatus(c, c.lastSeen) === status));
  const rows = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  return (
    <>
      <PageHeader title="Qualidade dos contatos" hint="Contagens do que está gravado. Nada é estimado.">
        <Link className={ghostCls} href="/empresas">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <div className="mb-4 grid gap-4 md:grid-cols-3">
        <Card title="Completude das empresas">
          <ul className="space-y-1 text-sm">
            <li>Site: {share(m.completeness.site)}</li>
            <li>CNAE: {share(m.completeness.cnae)}</li>
            <li>Cidade: {share(m.completeness.city)}</li>
            <li>E-mail aproveitável: {share(m.completeness.email)}</li>
            <li>Telefone aproveitável: {share(m.completeness.phone)}</li>
          </ul>
        </Card>
        <Card title="Precisão revisada">
          <p className="text-sm">{share(m.precision)}</p>
          <p className="mt-2 text-xs text-stone-600">Confirmados entre os achados automáticos que uma pessoa revisou. Amostras pequenas não representam a base.</p>
          <p className="mt-2 text-sm">{m.contacts} contato(s); {m.usable} aproveitável(is); {m.automatic} achado(s) no site.</p>
          <p className="mt-2 text-xs text-stone-600">
            {Object.entries(m.byStatus).map(([k, n]) => `${STATUS_LABEL[k as Status]}: ${n}`).join(" · ")}
          </p>
        </Card>
        <Card title="Custo e tempo">
          <ul className="space-y-1 text-sm">
            <li>Custo por contato útil: não informado (a busca no site não registra custo).</li>
            <li>Tempo economizado: não medido.</li>
            <li>Econodata e Apollo: não conectados.</li>
          </ul>
        </Card>
      </div>
      <Card title={`Revisar falsos positivos (${list.length} sem revisão)`}>
        <form className="mb-3 flex flex-wrap gap-2">
          <select className="rounded-md border border-stone-300 bg-white px-3 py-2 text-sm" name="estado" defaultValue={status} aria-label="Estado">
            <option value="">Todos os estados</option>
            {Object.entries(STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <button className={ghostCls}>Filtrar</button>
        </form>
        {!rows.length ? <Empty>Nenhum contato automático aguardando revisão.</Empty> : (
          <ul className="divide-y divide-stone-100">{rows.map((c) => (
            <li key={c.id} className="space-y-2 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Link className="font-medium underline" href={`/empresas/contatos/${c.id}`}>{c.email ?? c.phone ?? c.name}</Link>
                {c.email && c.phone && <span>{c.phone}</span>}
                <Badge>{KIND_LABEL[effectiveKind(c)]}</Badge>
                <Badge>{STATUS_LABEL[effectiveStatus(c, c.lastSeen)]}</Badge>
              </div>
              <p className="break-all text-stone-600">
                {c.company_id ? <Link className="underline" href={`/empresas/${c.company_id}`}>{names.get(c.company_id) ?? "Empresa"}</Link> : "Sem empresa"}
                {" · "}{c.source}
              </p>
              <form action={review} className="flex flex-wrap gap-2">
                <input type="hidden" name="id" value={c.id} /><input type="hidden" name="from" value="qualidade" />
                {Object.entries(VERDICTS).map(([k, l]) => <button key={k} className={ghostCls} name="verdict" value={k}>{l}</button>)}
              </form>
            </li>))}
          </ul>
        )}
        <Pagination page={page} hasNext={list.length > page * PAGE_SIZE} base={`/empresas/qualidade?estado=${status}`} />
      </Card>
    </>
  );
}
