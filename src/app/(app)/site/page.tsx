import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { likeTerm, PAGE_SIZE, pageOf } from "@/modules/sales/db";
import { txtName, txtValue } from "@/modules/site/hosts";
import { addDomain, createPage, removeDomain, saveBrand, setEmbed, verifyDomain } from "./actions";
import { PAGE_TEMPLATES } from "@/modules/site/templates";

export default async function Sites({ searchParams }: { searchParams: Promise<{ q?: string; estado?: string; p?: string; ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const sp = await searchParams;
  const page = pageOf(sp.p);
  let query = supabase.from("landing_pages").select("id,title,slug,published").eq("workspace_id", workspace.id)
    .order("title").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (sp.q) query = query.ilike("title", likeTerm(sp.q));
  if (sp.estado) query = query.eq("published", sp.estado === "publicada");
  const [{ data: pages }, { data: domains }] = await Promise.all([
    query, supabase.from("domains").select("id,host,verification_token,verified_at,allow_embed").eq("workspace_id", workspace.id).order("host"),
  ]);
  const siteUrl = `${appUrl()}/s/${workspace.slug}`;
  const owner = role === "owner";
  return (
    <>
      <PageHeader title="Sites e páginas" hint={siteUrl}>
        <a className={ghostCls} href={`/s/${workspace.slug}`} target="_blank" rel="noopener noreferrer">Abrir site</a>
      </PageHeader>
      <Flash params={sp} />
      <div className="grid gap-4">
        <Card title="Nova página de campanha">
          <form action={createPage} className="flex flex-wrap gap-2">
            <select className={`${inputCls} max-w-xs`} name="template" aria-label="Modelo">
              {Object.keys(PAGE_TEMPLATES).filter((k) => k !== "vazia").map((k) => <option key={k} value={k}>Modelo: {k}</option>)}
              <option value="vazia">Página vazia</option>
            </select>
            <input className={`${inputCls} max-w-md`} name="title" placeholder="Título (opcional com modelo)" aria-label="Título" />
            <button className={buttonCls}>Criar rascunho</button>
          </form>
        </Card>
        <form className="flex flex-wrap gap-2">
          <input className={`${inputCls} max-w-xs`} name="q" defaultValue={sp.q} placeholder="Buscar página" aria-label="Buscar" />
          <select className={`${inputCls} max-w-xs`} name="estado" defaultValue={sp.estado} aria-label="Situação">
            <option value="">Todas</option><option value="publicada">Publicadas</option><option value="rascunho">Rascunhos</option>
          </select>
          <button className={ghostCls}>Filtrar</button>
        </form>
        {!pages?.length ? <Empty>Nenhuma página.</Empty> : (
          <Table head={["Página", "Endereço", "Situação"]}>
            {pages.slice(0, PAGE_SIZE).map((p) => (
              <tr key={p.id}><td><Link className="underline" href={`/site/paginas/${p.id}`}>{p.title}</Link></td><td>/campanha/{p.slug}</td>
                <td><Badge tone={p.published ? "good" : "warn"}>{p.published ? "Publicada" : "Rascunho"}</Badge></td></tr>
            ))}
          </Table>
        )}
        <Pagination page={page} hasNext={(pages?.length ?? 0) > PAGE_SIZE} base={`/site?q=${encodeURIComponent(sp.q ?? "")}&estado=${encodeURIComponent(sp.estado ?? "")}`} />
        {owner && (
          <Card title="Marca">
            <form action={saveBrand} className="grid gap-3 md:grid-cols-2">
              <Field label="Nome exibido"><input className={inputCls} name="name" defaultValue={workspace.brand.name ?? workspace.name} /></Field>
              <Field label="Cor principal"><input className={inputCls} type="color" name="color" defaultValue={workspace.brand.color ?? "#1f4d3f"} /></Field>
              <Field label="Chamada da capa"><input className={inputCls} name="tagline" defaultValue={workspace.brand.tagline} /></Field>
              <Field label="WhatsApp comercial"><input className={inputCls} name="whatsapp" type="tel" defaultValue={workspace.brand.whatsapp} /></Field>
              <Field label="Política de privacidade (endereço https)"><input className={inputCls} name="privacy_url" type="url" defaultValue={workspace.brand.privacy_url} /></Field>
              <Field label="Texto de apresentação"><textarea className={inputCls} name="intro" defaultValue={workspace.brand.intro} /></Field>
              <Field label="Logo (PNG, JPG ou WEBP)"><input type="file" name="logo" accept="image/png,image/jpeg,image/webp" /></Field>
              <button className={buttonCls}>Salvar marca</button>
            </form>
          </Card>
        )}
        <Card title="Domínios">
          {owner && (
            <form action={addDomain} className="mb-3 flex gap-2">
              <input className={`${inputCls} max-w-md`} name="host" required placeholder="loja.suaempresa.com.br" aria-label="Domínio" />
              <button className={buttonCls}>Cadastrar</button>
            </form>
          )}
          {!domains?.length && <p className="text-sm text-stone-600">Nenhum domínio. O domínio serve o site próprio ou libera a incorporação por iframe nele.</p>}
          <ul className="space-y-3">
            {domains?.map((d) => (
              <li key={d.id} className="border-t border-stone-200 pt-3 text-sm">
                <p className="font-medium">{d.host} <Badge tone={d.verified_at ? "good" : "warn"}>{d.verified_at ? "Verificado" : "Não verificado"}</Badge> {d.allow_embed && <Badge>Iframe liberado</Badge>}</p>
                {!d.verified_at && <p className="break-all text-stone-600">TXT <code>{txtName(d.host)}</code> com valor <code>{txtValue(d.verification_token)}</code></p>}
                {owner && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {!d.verified_at && <form action={verifyDomain}><input type="hidden" name="id" value={d.id} /><button className={ghostCls}>Verificar DNS</button></form>}
                    <form action={setEmbed}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="allow" value={d.allow_embed ? "0" : "1"} /><button className={ghostCls}>{d.allow_embed ? "Bloquear iframe" : "Permitir iframe"}</button></form>
                    <form action={removeDomain}><input type="hidden" name="id" value={d.id} /><button className={ghostCls}>Remover</button></form>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-3 break-all text-xs text-stone-600">Para incorporar: <code>{`<iframe src="${siteUrl}/cotar" width="100%" height="900" title="Pedir cotação"></iframe>`}</code></p>
        </Card>
      </div>
    </>
  );
}
