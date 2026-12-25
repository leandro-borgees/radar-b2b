import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { LinkButton } from "../../cotacoes/link-button";
import { createArtLink, prepareArtUpload, revokeArtLink, uploadArt } from "../actions";
import { DirectUploadForm } from "@/components/direct-upload-form";
import { MOCKUP_WARNING } from "@/modules/sales/mockup";
import { catalogUrl } from "@/modules/site/data";
import { MockupForm } from "./mockup-form";

export default async function QuoteArt({ params, searchParams }: { params: Promise<{ quote: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { quote: id } = await params;
  const { data: quote } = await supabase.from("quotes").select("id,number").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!quote) notFound();
  const { data: versions } = await supabase.from("art_versions").select("id,version,status,token_expires_at,decided_by_name,decided_at,comment")
    .eq("workspace_id", workspace.id).eq("quote_id", id).order("version", { ascending: false });
  const [{ data: photographed }, { data: mockups }] = await Promise.all([
    supabase.from("products").select("id,name,photos").eq("workspace_id", workspace.id).order("name").limit(1000),
    supabase.from("creative_assets").select("id,body,created_at").eq("workspace_id", workspace.id).eq("quote_id", id).eq("kind", "mockup")
      .order("created_at", { ascending: false }),
  ]);
  const products = (photographed ?? []).filter((p) => p.photos.length)
    .map((p) => ({ id: p.id as string, name: p.name as string, photos: (p.photos as string[]).map((path) => ({ path, url: catalogUrl(path) })) }));
  return (
    <>
      <PageHeader title={`Arte do orçamento ${quote.number}`}><Link className={ghostCls} href={`/cotacoes/${id}`}>Ver orçamento</Link></PageHeader>
      <Flash params={await searchParams} />
      <Card title="Enviar nova versão">
        <DirectUploadForm prepare={prepareArtUpload} finalize={uploadArt} hidden={{ quote_id: id }}
          accept="image/png,image/jpeg,image/webp,application/pdf" label="Arquivo da arte" button="Enviar (até 25 MB)"
          className="flex flex-wrap gap-2" buttonClassName={buttonCls} />
      </Card>
      <div className="mt-4 grid gap-3">
        {!versions?.length && <Empty>Nenhuma versão enviada.</Empty>}
        {versions?.map((v) => (
          <Card key={v.id} title={`Versão ${v.version}`}>
            <p className="text-sm"><Badge tone={v.status === "approved" ? "good" : v.status === "changes_requested" ? "warn" : "neutral"}>{v.status}</Badge>
              {v.decided_by_name && ` ${v.decided_by_name}, ${date(v.decided_at, workspace.timezone)}`}{v.comment && `: ${v.comment}`}</p>
            <Link className="text-sm underline" href={`/artes/arquivo/${v.id}`} prefetch={false}>Abrir arquivo</Link>
            {v.status === "pending" && (
              <div className="mt-3 space-y-2">
                <LinkButton action={createArtLink} hidden={{ id: v.id }} label="Gerar link de aprovação (7 dias)" />
                {v.token_expires_at && (
                  <form action={revokeArtLink} className="text-sm">
                    <input type="hidden" name="id" value={v.id} /><input type="hidden" name="quote_id" value={id} />
                    Link ativo até {date(v.token_expires_at, workspace.timezone)}. <button className={ghostCls}>Revogar</button>
                  </form>
                )}
              </div>
            )}
          </Card>
        ))}
      </div>
      <div className="mt-4">
        <Card title="Simulações (mockups)">
          <p className="mb-3 text-sm text-stone-600">{MOCKUP_WARNING} Não é foto de produto entregue nem substitui a arte aprovada.</p>
          {!!mockups?.length && (
            <ul className="mb-4 space-y-1 text-sm">
              {mockups.map((m) => (
                <li key={m.id}><Badge tone="warn">Simulação</Badge> {m.body} {date(m.created_at)}{" "}
                  <Link className="underline" href={`/artes/mockup/${m.id}`} prefetch={false}>Abrir</Link></li>
              ))}
            </ul>
          )}
          {products.length ? <MockupForm quoteId={id} products={products} />
            : <Empty>Nenhum produto com foto. <Link className="underline" href="/catalogo/pendencias">Ver pendências do catálogo</Link></Empty>}
        </Card>
      </div>
    </>
  );
}
