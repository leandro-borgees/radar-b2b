import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { LinkButton } from "../../cotacoes/link-button";
import { createArtLink, revokeArtLink, uploadArt } from "../actions";

export default async function QuoteArt({ params, searchParams }: { params: Promise<{ quote: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { quote: id } = await params;
  const { data: quote } = await supabase.from("quotes").select("id,number").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!quote) notFound();
  const { data: versions } = await supabase.from("art_versions").select("id,version,status,token_expires_at,decided_by_name,decided_at,comment")
    .eq("workspace_id", workspace.id).eq("quote_id", id).order("version", { ascending: false });
  return (
    <>
      <PageHeader title={`Arte do orçamento ${quote.number}`}><Link className={ghostCls} href={`/cotacoes/${id}`}>Ver orçamento</Link></PageHeader>
      <Flash params={await searchParams} />
      <Card title="Enviar nova versão">
        <form action={uploadArt} className="flex flex-wrap gap-2">
          <input type="hidden" name="quote_id" value={id} />
          <input type="file" name="file" required accept="image/png,image/jpeg,image/webp,application/pdf" aria-label="Arquivo da arte" />
          <button className={buttonCls}>Enviar (até 25 MB)</button>
        </form>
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
    </>
  );
}
