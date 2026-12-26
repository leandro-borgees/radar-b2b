import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { uuid } from "@/modules/crm/schemas";
import { NOT_COVERED } from "@/modules/privacy/service";
import { anonymize, correct } from "../actions";

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }>;
}) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const { data: c } = await supabase.from("contacts").select("id,name,job_title,email,phone")
    .eq("workspace_id", workspace.id).eq("id", id.data).maybeSingle();
  if (!c) notFound();
  return (
    <>
      <PageHeader title={c.name} hint="Pedido do titular"><Link className={ghostCls} href="/configuracoes/privacidade">Voltar</Link></PageHeader>
      <Flash params={await searchParams} />
      <div className="space-y-4">
        <Card title="Exportar">
          <a className={ghostCls} href={`/configuracoes/privacidade/${c.id}/exportar`}>Baixar dados (JSON)</a>
        </Card>
        <Card title="Corrigir">
          <form action={correct} className="grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="id" value={c.id} />
            <Field label="Nome"><input className={inputCls} name="name" defaultValue={c.name} required /></Field>
            <Field label="Cargo"><input className={inputCls} name="job_title" defaultValue={c.job_title ?? ""} /></Field>
            <Field label="E-mail"><input className={inputCls} type="email" name="email" defaultValue={c.email ?? ""} /></Field>
            <Field label="Telefone"><input className={inputCls} name="phone" defaultValue={c.phone ?? ""} /></Field>
            <div><button className={buttonCls}>Salvar correção</button></div>
          </form>
        </Card>
        <Card title="Anonimizar (não pode ser desfeito)">
          <p className="mb-2 text-sm">Apaga nome, contatos, mensagens e textos ligados a este titular. Datas, etapas e valores ficam.
            O primeiro nome e os apelidos só são procurados no que está ligado a ele. Links de proposta e arte em aberto são revogados.
            O e-mail e o telefone continuam na lista de supressão para não haver nova abordagem.</p>
          <p className="text-sm font-medium">Não é alcançado:</p>
          <ul className="mb-3 list-disc pl-5 text-sm text-stone-600">{NOT_COVERED.map((t) => <li key={t}>{t}</li>)}</ul>
          <form action={anonymize} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="id" value={c.id} />
            <Field label="Apelidos usados (separe com ;)"><input className={inputCls} name="aliases" autoComplete="off" /></Field>
            <Field label="Digite ANONIMIZAR"><input className={inputCls} name="confirm" autoComplete="off" required /></Field>
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input type="checkbox" name="files" /> Apagar também os anexos ligados a este titular
            </label>
            <button className={buttonCls}>Anonimizar titular</button>
          </form>
        </Card>
      </div>
    </>
  );
}
