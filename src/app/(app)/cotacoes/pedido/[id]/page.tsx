import { notFound } from "next/navigation";
import { buttonCls, Card, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { createQuote } from "../../actions";

export default async function Request({ params }: { params: Promise<{ id: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { id } = await params;
  const { data: r } = await supabase.from("quote_requests")
    .select("*, products(name), attachments(id,file_name,storage_path)").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!r) notFound();
  const files = await Promise.all((r.attachments as { id: string; file_name: string; storage_path: string }[]).map(async (a) => ({
    ...a, url: (await supabase.storage.from("private-files").createSignedUrl(a.storage_path, 300, { download: a.file_name })).data?.signedUrl,
  })));
  const facts: [string, string | null][] = [
    ["Nome", r.name], ["Empresa", r.company_name], ["WhatsApp", r.phone], ["CPF/CNPJ", r.document],
    ["Produto", (r.products as { name: string } | null)?.name ?? null], ["Quantidade", r.quantity ? String(r.quantity) : "Indefinida"],
    ["Cidade/CEP", r.city], ["Prazo", r.needed_by ? date(r.needed_by) : "Indefinido"], ["Recebido em", date(r.created_at, workspace.timezone)],
    ["Clique no WhatsApp", r.whatsapp_clicked_at ? date(r.whatsapp_clicked_at, workspace.timezone) : "Não"],
    ["Conversa iniciada", r.conversation_at ? date(r.conversation_at, workspace.timezone) : "Não registrada"],
    ["Origem", Object.entries(r.origin as Record<string, string>).map(([k, v]) => `${k}=${v}`).join("; ")],
  ];
  return (
    <>
      <PageHeader title={`Pedido ${r.protocol}`} hint={`Referência ${r.public_ref}`} />
      <Card>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">{facts.map(([k, v]) => <div key={k}><dt className="text-stone-600">{k}</dt><dd className="break-words">{v || "—"}</dd></div>)}</dl>
        {r.description && <p className="mt-4 whitespace-pre-line text-sm">{r.description}</p>}
        {files.map((f) => f.url && <a key={f.id} className="mt-3 block underline" href={f.url}>{f.file_name}</a>)}
      </Card>
      {r.opportunity_id && (
        <form action={createQuote} className="mt-4 flex flex-wrap gap-2">
          <input type="hidden" name="opportunity_id" value={r.opportunity_id} />
          <input className={`${inputCls} max-w-xs`} name="billed_by" required defaultValue={workspace.name} aria-label="Quem fatura" />
          <button className={buttonCls}>Criar orçamento</button>
        </form>
      )}
    </>
  );
}
