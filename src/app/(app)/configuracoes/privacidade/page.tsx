import Link from "next/link";
import { buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { pageNumber, searchTerm } from "@/modules/crm/util";
import { CATEGORIES, CATEGORY_KEYS, PURGE_KIND, purgePolicy, type PurgeContent } from "@/modules/privacy/retention";
import { retentionCandidates, retentionMonths } from "@/modules/privacy/service";
import { Back } from "../back";
import { approveExpiry, previewExpiry, saveAdsConsent, savePurgePolicy, saveRetention } from "./actions";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const sp = await searchParams;
  const term = searchTerm(sp.q), page = pageNumber(sp.p);
  const found = term ? await supabase.from("contacts").select("id,name,email,phone").eq("workspace_id", workspace.id)
    .or(`name.ilike.%${term}%,email.ilike.%${term}%,phone.ilike.%${term}%`).order("name").limit(30) : null;
  const settings = await supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle();
  const months = retentionMonths(settings.data?.channels);
  const review = months ? await retentionCandidates(supabase, workspace.id, months, page) : null;
  const policy = purgePolicy(settings.data?.channels);
  const pending = (await supabase.from("approvals").select("id,content,content_hash,expires_at")
    .eq("workspace_id", workspace.id).eq("action_kind", PURGE_KIND).in("status", ["pending", "approved"])
    .gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(1)).data?.[0];
  const preview = pending?.content as PurgeContent | undefined;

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
        <Card title="Conversões enviadas a anúncios">
          <p className="mb-3 text-sm text-stone-600">Contato descadastrado ou na lista de supressão nunca é informado à plataforma de anúncios.</p>
          <form action={saveAdsConsent} className="space-y-2">
            <label className="flex gap-2 text-sm"><input type="checkbox" name="required"
              defaultChecked={(settings.data?.channels as { privacy?: { ads_require_marketing?: boolean } } | null)?.privacy?.ads_require_marketing === true} />
              Só enviar quando o contato tiver &quot;Marketing autorizado&quot; registrado</label>
            <button className={buttonCls}>Salvar</button>
          </form>
        </Card>
        <Card title="Expurgo de registros">
          <p className="mb-3 text-sm text-stone-600">Desligado por padrão. Com um prazo definido, você gera uma prévia, confere e aprova: só então
            os registros da prévia são tratados, e a ação fica na auditoria. Supressões e vendas ganhas não entram; cópias em backups e
            provedores externos não são alcançadas.</p>
          <form action={savePurgePolicy} className="space-y-2">
            {CATEGORY_KEYS.map((k) => (
              <label key={k} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0">{CATEGORIES[k]}</span>
                <input className={inputCls + " !w-20 shrink-0"} type="number" name={k} min={0} max={120} defaultValue={policy[k] ?? 0} />
              </label>
            ))}
            <p className="text-xs text-stone-500">Valores em meses; 0 desliga.</p>
            <button className={buttonCls}>Salvar prazos</button>
          </form>
          <form action={previewExpiry} className="mt-3"><button className={ghostCls}>Gerar prévia (não apaga nada)</button></form>
          {pending && preview && (
            <section aria-label="Prévia do expurgo" className="mt-4 border-t border-stone-200 pt-3">
              <ul className="space-y-1 text-sm">{CATEGORY_KEYS.filter((k) => preview.ids[k]?.length).map((k) => (
                <li key={k}>
                  <details>
                    <summary><strong>{preview.ids[k]!.length}</strong> · {CATEGORIES[k]} · anteriores a {preview.cutoffs[k]?.slice(0, 10)}</summary>
                    <p className="break-all text-xs text-stone-500">{preview.ids[k]!.join(", ")}</p>
                  </details>
                </li>
              ))}</ul>
              <form action={approveExpiry} className="mt-3 flex flex-wrap items-end gap-2">
                <input type="hidden" name="id" value={pending.id} />
                <input type="hidden" name="hash" value={pending.content_hash} />
                <Field label="Digite EXPURGAR (não pode ser desfeito)"><input className={inputCls} name="confirm" autoComplete="off" required /></Field>
                <button className={buttonCls}>Aprovar e expurgar</button>
              </form>
            </section>
          )}
        </Card>
      </div>
    </>
  );
}
