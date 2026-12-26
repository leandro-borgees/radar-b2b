import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { date, today } from "@/lib/format";
import { catalogUrl } from "@/modules/site/data";
import { contentOf, contentWarnings, experimentsOf, landingResults, listBlocks, listVersions } from "@/modules/site/landing";
import {
  addPageBlock, addPagePhoto, changeAddress, publishVersion, removePageBlock, removePagePhoto, savePage, startTest, stopTest, unpublishPage,
} from "../../actions";

const STATUS = { running: "Em andamento", stopped: "Encerrado", interrupted: "Interrompido pela despublicação" };

export default async function EditPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string; campanha?: string }>;
}) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const { id } = await params;
  const [{ data: page }, { data: categories }, { data: campaigns }] = await Promise.all([
    supabase.from("landing_pages").select("*").eq("workspace_id", workspace.id).eq("id", id).maybeSingle(),
    supabase.from("categories").select("id,name").eq("workspace_id", workspace.id).order("name"),
    supabase.from("campaigns").select("name,channel,external_id").eq("workspace_id", workspace.id).not("external_id", "is", null),
  ]);
  if (!page) notFound();
  const versions = await listVersions(supabase, workspace.id, page.id);
  // O formulário parte do rascunho mais recente.
  const draft = versions?.[0]?.content ?? contentOf(page);
  const warnings = contentWarnings(draft);
  const [library, { data: others }] = await Promise.all([
    listBlocks(supabase, workspace.id),
    supabase.from("landing_pages").select("id,title").eq("workspace_id", workspace.id).eq("published", true).neq("id", page.id).order("title"),
  ]);
  const experiments = await experimentsOf(supabase, workspace.id, page.id);
  const latest = experiments[0] ?? null;
  const results = versions
    ? await landingResults(supabase, workspace.id, page.id, latest, role !== "media") : null;
  const number = (versionId: string) => versions?.find((v) => v.id === versionId)?.number ?? "?";
  const url = `${appUrl()}/s/${workspace.slug}/campanha/${page.slug}`;
  const campaign = campaigns?.find((c) => c.external_id === sp.campanha);
  const tagged = (source: string, medium: string) => `${url}?${new URLSearchParams({
    utm_source: source, utm_medium: medium, utm_campaign: page.slug, ...(campaign ? { campaign_id: campaign.external_id! } : {}),
  })}`;

  return (
    <>
      <PageHeader title={page.title} hint={`/s/${workspace.slug}/campanha/${page.slug}`}>
        {page.published && <a className={ghostCls} href={url} target="_blank" rel="noopener noreferrer">Ver página</a>}
        <Link className={ghostCls} href="/site">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <div className="grid grid-cols-1 gap-4">
        <Card title={versions ? "Rascunho" : "Conteúdo"}>
          {versions && <p className="mb-3 text-sm text-stone-600">Salvar cria uma versão. O que está no ar só muda quando você publicar.</p>}
          <form action={savePage} className="grid max-w-2xl gap-3">
            <input type="hidden" name="id" value={page.id} />
            <Field label="Título"><input className={inputCls} name="title" defaultValue={draft.title} required /></Field>
            <Field label="Texto"><textarea className={inputCls} name="body" rows={8} defaultValue={draft.body} /></Field>
            <Field label="Vitrine (categoria com produtos publicados)">
              <select className={inputCls} name="category_id" defaultValue={draft.category_id}>
                <option value="">Sem vitrine</option>{categories?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            {versions ? (
              <>
                <Field label="Data do evento (opcional)"><input className={inputCls} type="date" name="event_date" defaultValue={draft.event_date} /></Field>
                {draft.event_date && draft.event_date < today(workspace.timezone) && <p className="text-sm text-amber-900">A data do evento já passou e não aparece na página.</p>}
                <Field label="Texto do botão"><input className={inputCls} name="cta" defaultValue={draft.cta} maxLength={60} /></Field>
                <Field label="Título para buscadores"><input className={inputCls} name="seo_title" defaultValue={draft.seo_title} maxLength={70} /></Field>
                <Field label="Descrição para buscadores"><textarea className={inputCls} name="seo_description" rows={2} defaultValue={draft.seo_description} maxLength={170} /></Field>
                <details className="text-sm">
                  <summary className="cursor-pointer">Planejamento (não aparece na página)</summary>
                  <div className="mt-2 grid gap-3">
                    <Field label="Público"><input className={inputCls} name="audience" defaultValue={draft.audience} /></Field>
                    <Field label="Palavra-chave ou intenção"><input className={inputCls} name="keyword" defaultValue={draft.keyword} /></Field>
                    <Field label="Região"><input className={inputCls} name="region" defaultValue={draft.region} /></Field>
                    <Field label="Oferta"><input className={inputCls} name="offer" defaultValue={draft.offer} /></Field>
                  </div>
                </details>
              </>
            ) : <label className="text-sm"><input type="checkbox" name="published" defaultChecked={page.published} /> Publicada</label>}
            <button className={buttonCls}>{versions ? "Salvar rascunho" : "Salvar"}</button>
          </form>
          {!!warnings.length && (
            <ul className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
              {warnings.map((w, i) => <li key={i}>{w.severity === "hard" ? "Impede publicar" : "Confira antes de publicar"}: {w.fix} ({w.evidence})</li>)}
            </ul>
          )}
        </Card>

        {versions && (
          <Card title="Fotos e blocos do rascunho">
            {!!draft.photos.length && (
              <ul className="mb-3 flex flex-wrap gap-3">
                {draft.photos.map((p) => (
                  <li key={p.path} className="w-40 text-sm">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={catalogUrl(p.path)} alt={p.alt} className="h-28 w-40 object-cover" />
                    <p className="break-words">{p.alt}</p>
                    <form action={removePagePhoto}><input type="hidden" name="id" value={page.id} /><input type="hidden" name="path" value={p.path} /><button className="underline">Remover</button></form>
                  </li>
                ))}
              </ul>
            )}
            <form action={addPagePhoto} className="grid max-w-2xl gap-3">
              <input type="hidden" name="id" value={page.id} />
              <Field label="Foto própria (PNG, JPG ou WEBP até 4 MB)"><input className={inputCls} type="file" name="photo" accept="image/png,image/jpeg,image/webp" required /></Field>
              <Field label="Texto alternativo (o que a foto mostra)"><input className={inputCls} name="alt" required minLength={3} maxLength={160} /></Field>
              <label className="text-sm"><input type="checkbox" name="rights" required /> A foto é real e temos direito de usá-la. O arquivo fica em endereço público.</label>
              <button className={ghostCls}>Adicionar foto</button>
            </form>
            {draft.blocks.map((b, i) => (
              <div key={i} className="mt-3 rounded-md border border-stone-200 p-3 text-sm">
                <p className="font-medium">{b.heading}</p><p className="whitespace-pre-line">{b.body}</p>
                <form action={removePageBlock}><input type="hidden" name="id" value={page.id} /><input type="hidden" name="index" value={i} /><button className="underline">Remover</button></form>
              </div>
            ))}
            {!!library?.length && (
              <form action={addPageBlock} className="mt-3 flex flex-wrap gap-2">
                <input type="hidden" name="id" value={page.id} />
                <select className={`${inputCls} max-w-md`} name="block" aria-label="Bloco salvo">{library.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
                <button className={ghostCls}>Inserir bloco salvo</button>
              </form>
            )}
            <form action={addPageBlock} className="mt-3 grid max-w-2xl gap-3">
              <input type="hidden" name="id" value={page.id} />
              <Field label="Título do bloco"><input className={inputCls} name="heading" required maxLength={120} /></Field>
              <Field label="Texto do bloco"><textarea className={inputCls} name="block_body" rows={3} maxLength={2000} /></Field>
              {library && <Field label="Salvar para reutilizar com o nome (opcional; mesmo nome substitui)"><input className={inputCls} name="name" maxLength={80} /></Field>}
              <button className={ghostCls}>Adicionar bloco</button>
            </form>
          </Card>
        )}

        {versions && (
          <Card title="Versões">
            {versions.length ? (
              <Table head={["Versão", "Título", "Criada em", ""]}>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td>{v.number} {page.published && page.published_version_id === v.id && <Badge tone="good">No ar</Badge>}</td>
                    <td>{v.content.title}</td>
                    <td>{date(v.created_at, workspace.timezone)}</td>
                    <td className="flex flex-wrap gap-2">
                      <Link className={ghostCls} href={`/site/paginas/${page.id}/previa?versao=${v.id}`}>Prévia</Link>
                      {!(page.published && page.published_version_id === v.id) && (
                        <form action={publishVersion}>
                          <input type="hidden" name="id" value={page.id} /><input type="hidden" name="version" value={v.id} />
                          <button className={ghostCls}>Publicar</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            ) : <p className="text-sm">Salve o rascunho para criar a primeira versão.</p>}
            <p className="mt-2 text-sm text-stone-600">Publicar uma versão antiga reverte a página para ela.</p>
            {page.published && (
              <form action={unpublishPage} className="mt-3 flex flex-wrap items-center gap-2">
                <input type="hidden" name="id" value={page.id} />
                <select className={`${inputCls} max-w-md`} name="redirect_to" aria-label="Quem abrir este endereço vai para">
                  <option value="">Mostrar &quot;página não encontrada&quot;</option><option value="home">Levar ao início do site</option>
                  {others?.map((o) => <option key={o.id} value={o.id}>Levar para: {o.title}</option>)}
                </select>
                <button className={ghostCls}>Despublicar</button>
              </form>
            )}
          </Card>
        )}

        <Card title="Endereço">
          <form action={changeAddress} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="id" value={page.id} />
            <Field label="Endereço da página"><input className={inputCls} name="slug" defaultValue={page.slug} required maxLength={80} /></Field>
            <button className={ghostCls}>Mudar endereço</button>
          </form>
          <p className="mt-2 text-sm text-stone-600">Quem abrir o endereço antigo é levado ao novo.</p>
        </Card>

        {versions && results && (
          <Card title="Resultado e teste A/B">
            <p className="text-sm">
              {latest ? `Teste ${STATUS[latest.status].toLowerCase()}: "${latest.hypothesis}" (A = versão ${number(latest.version_a)}, B = versão ${number(latest.version_b)}).` : "Sem teste. Todas as visitas contam na A."}
              {results.expired && " O prazo máximo acabou: todos veem a versão publicada."}
            </p>
            <Table head={["Variante", "Visitantes", "Leads", "Pedidos", "Saíram sem enviar", "Abandonaram o formulário"]}>
              {(["a", "b"] as const).filter((v) => latest || v === "a").map((v) => (
                <tr key={v}>
                  <td>{v.toUpperCase()}</td><td>{results[v].views}</td><td>{results[v].leads}</td>
                  <td>{results.showOrders ? results[v].orders : "sem permissão"}</td><td>{results[v].views - results[v].leads}</td>
                  <td>{results[v].abandoned} de {results[v].started} que começaram</td>
                </tr>
              ))}
            </Table>
            {results.verdict && <p className="mt-2 text-sm font-medium">{results.verdict.text}</p>}
            {latest?.status === "running" ? (
              <form action={stopTest} className="mt-3">
                <input type="hidden" name="id" value={page.id} /><input type="hidden" name="experiment" value={latest.id} />
                <button className={ghostCls}>Encerrar teste</button>
              </form>
            ) : page.published && page.published_version_id && versions.length > 1 && (
              <form action={startTest} className="mt-3 grid max-w-2xl gap-3 md:grid-cols-2">
                <input type="hidden" name="id" value={page.id} />
                <Field label="Hipótese"><input className={inputCls} name="hypothesis" required minLength={10} /></Field>
                <Field label="Versão B">
                  <select className={inputCls} name="version">
                    {versions.filter((v) => v.id !== page.published_version_id).map((v) => <option key={v.id} value={v.id}>{v.number}: {v.content.title}</option>)}
                  </select>
                </Field>
                <Field label="Visitantes mínimos por variante"><input className={inputCls} type="number" name="min_sample" min={50} defaultValue={200} /></Field>
                <Field label="Janela mínima (dias)"><input className={inputCls} type="number" name="min_days" min={1} defaultValue={7} /></Field>
                <Field label="Parar após (dias)"><input className={inputCls} type="number" name="max_days" min={1} defaultValue={30} /></Field>
                <button className={buttonCls}>Iniciar teste</button>
              </form>
            )}
          </Card>
        )}

        <Card title="Links com rastreamento">
          {!!campaigns?.length && (
            <form className="mb-2 flex flex-wrap gap-2">
              <select className={`${inputCls} max-w-md`} name="campanha" defaultValue={sp.campanha ?? ""} aria-label="Campanha">
                <option value="">Sem campanha</option>{campaigns.map((c) => <option key={c.external_id} value={c.external_id!}>{c.name}</option>)}
              </select>
              <button className={ghostCls}>Gerar links</button>
            </form>
          )}
          <p className="break-all text-sm">Google Ads: <code>{tagged("google", "cpc")}</code></p>
          <p className="break-all text-sm">Instagram Ads: <code>{tagged("instagram", "paid")}</code></p>
        </Card>
      </div>
    </>
  );
}
