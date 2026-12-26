import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COLUMNS, type Material } from "@/modules/materials/service";
import { save } from "../../actions";

export default async function EditMaterial({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ erro?: string }>;
}) {
  const sp = await searchParams;
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { id } = await params;
  const { data } = await supabase.from("materials").select(COLUMNS).eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  const material = data as Material | null;
  if (!material || material.status === "revoked") notFound();
  const c = material.content;
  return (
    <>
      <PageHeader title={`Editar: ${material.title}`} hint={`Versão ${material.version}. Salvar cria uma nova versão em rascunho.`}>
        <Link className={ghostCls} href="/marketing/materiais">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <p className="mb-3 text-sm text-stone-600">O que está publicado só muda quando a nova versão for aprovada. Linhas com preço só podem ser mantidas ou apagadas.</p>
      <form action={save} className="grid max-w-3xl gap-4">
        <input type="hidden" name="id" value={material.id} />
        <Field label="Título"><input className={inputCls} name="title" defaultValue={c.title} required maxLength={200} /></Field>
        <Field label="Introdução"><textarea className={inputCls} name="intro" rows={3} defaultValue={c.intro} maxLength={1000} /></Field>
        {c.sections.map((s, i) => (
          <Card key={i} title={`Seção ${i + 1}`}>
            <div className="grid gap-3">
              <Field label="Título (apague para remover a seção)"><input className={inputCls} name={`s${i}_heading`} defaultValue={s.heading} maxLength={160} /></Field>
              <Field label="Texto"><textarea className={inputCls} name={`s${i}_text`} rows={2} defaultValue={s.text ?? ""} /></Field>
              <Field label="Itens (um por linha)"><textarea className={inputCls} name={`s${i}_items`} rows={Math.min(12, s.items.length + 1)} defaultValue={s.items.join("\n")} /></Field>
            </div>
          </Card>
        ))}
        <Field label="Observações finais (uma por linha)"><textarea className={inputCls} name="notes" rows={4} defaultValue={c.notes.join("\n")} /></Field>
        <button className={buttonCls}>Salvar nova versão</button>
      </form>
    </>
  );
}
