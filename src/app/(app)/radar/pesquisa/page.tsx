import { buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { saveResearch } from "../actions";
import { EventPicker, Tabs } from "../parts";

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { data, error } = await supabase.from("events").select("id,name,edition").eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false }).limit(100);
  if (error) throw new Error(error.message);
  return (
    <>
      <PageHeader title="Pesquisa manual" hint="Pesquise, vincule o link encontrado e salve a oportunidade" />
      <Tabs />
      <Flash params={await searchParams} />
      <Card title="1. Buscar no Google">
        <form action="https://www.google.com/search" target="_blank" rel="noopener noreferrer" className="flex gap-2">
          <input className={inputCls} name="q" placeholder="expositores feira 2027" aria-label="Termos da busca" required />
          <button className={ghostCls}>Abrir</button>
        </form>
      </Card>
      <div className="mt-4">
        <Card title="2. Vincular o que encontrou">
          <form action={saveResearch} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Empresa"><input className={inputCls} name="company" required /></Field>
              <Field label="Link da evidência"><input className={inputCls} type="url" name="evidence_url" required /></Field>
              <Field label="Site da empresa"><input className={inputCls} name="domain" /></Field>
              <Field label="CNPJ"><input className={inputCls} name="document" inputMode="numeric" /></Field>
              <Field label="Estande"><input className={inputCls} name="booth" /></Field>
              <Field label="Papel">
                <select className={inputCls} name="role">{["expositor", "organizador", "agencia", "patrocinador", "outro"].map((r) => <option key={r}>{r}</option>)}</select>
              </Field>
            </div>
            <EventPicker events={data} />
            <button className={buttonCls}>Salvar oportunidade</button>
          </form>
        </Card>
      </div>
    </>
  );
}
