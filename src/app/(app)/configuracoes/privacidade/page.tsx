import Link from "next/link";
import { buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { pageNumber, searchTerm } from "@/modules/crm/util";
import { retentionCandidates, retentionMonths } from "@/modules/privacy/service";
import { Back } from "../back";
import { saveRetention } from "./actions";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const sp = await searchParams;
  const term = searchTerm(sp.q), page = pageNumber(sp.p);
  const found = term ? await supabase.from("contacts").select("id,name,email,phone").eq("workspace_id", workspace.id)
    .or(`name.ilike.%${term}%,email.ilike.%${term}%,phone.ilike.%${term}%`).order("name").limit(30) : null;
  const settings = await supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle();
  const months = retentionMonths(settings.data?.channels);
  const review = months ? await retentionCandidates(supabase, workspace.id, months, page) : null;

  return (
    <>
      <PageHeader title="Privacidade (LGPD)" hint="Exportar, corrigir e anonimizar dados de um titular. Só o proprietário."><Back /></PageHeader>
      <Flash params={sp} />
      <div className="space-y-4">
        <Card title="Localizar titular">
          <form className="mb-3 flex gap-2">
            <input className={inputCls + " sm:max-w-sm"} name="q" defaultValue={sp.q} placeholder="Nome, e-mail ou telefone" aria-label="Buscar titular" />
            <button className={ghostCls}>Buscar</button>
          </form>
          {found && (!found.data?.length ? <Empty>Nenhum contato encontrado.</Empty> : (
            <ul className="space-y-1 text-sm">{found.data.map((c) => (
              <li key={c.id}><Link className="underline" href={`/configuracoes/privacidade/${c.id}`}>{c.name}</Link> {c.email} {c.phone}</li>
            ))}</ul>
          ))}
        </Card>
        <Card title="Retenção">
          <p className="mb-3 text-sm text-stone-600">Desligada por padrão. Ligada, apenas lista contatos sem movimento para você revisar: nada é apagado sozinho.</p>
          <form action={saveRetention} className="flex flex-wrap items-end gap-2">
            <Field label="Revisar após (meses; 0 desliga)">
              <input className={inputCls} type="number" name="months" min={0} max={120} defaultValue={months ?? 0} />
            </Field>
            <button className={buttonCls}>Salvar</button>
          </form>
          {review && (!review.candidates.length ? <p className="mt-3 text-sm">Nenhum candidato nesta página.</p> : (
            <ul className="mt-3 space-y-1 text-sm">{review.candidates.map((c) => (
              <li key={c.id}><Link className="underline" href={`/configuracoes/privacidade/${c.id}`}>{c.name}</Link> (cadastrado em {c.created_at.slice(0, 10)})</li>
            ))}</ul>
          ))}
          {review && <Pagination page={page} hasNext={review.hasNext} base="/configuracoes/privacidade" />}
        </Card>
      </div>
    </>
  );
}
