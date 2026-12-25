import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { date } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { googleLeadKey, META_LEAD_SCOPES } from "@/modules/ads/leads";
import { createConnection, disconnect, rotateLeadKey, testConnection, updateConnection } from "../actions";
import { CONNECTION_STATUS } from "../labels";

const FIELDS: Record<string, [string, string][]> = {
  google_ads: [
    ["loginCustomerId", "ID da conta administradora (opcional)"],
    ["qualifiedActionId", "ID da ação de conversão: cotação qualificada"],
    ["saleActionId", "ID da ação de conversão: venda"],
  ],
  instagram_ads: [
    ["pageId", "ID da Página"], ["instagramUserId", "ID do usuário do Instagram"], ["datasetId", "ID do dataset (site)"],
    ["whatsappDatasetId", "ID do dataset do WhatsApp"], ["wabaId", "ID da conta do WhatsApp Business"],
  ],
};
const PROVIDER: Record<string, string> = { google_ads: "Google Ads", instagram_ads: "Instagram Ads" };
const SIZE = 10;
const codeCls = "break-all rounded bg-stone-100 px-1 font-mono text-xs";

function LeadSetup({ c, last }: { c: { id: string; provider: string; config: Record<string, string>; permissions: string[] }; last?: string }) {
  const google = c.provider === "google_ads";
  const missing = google ? [] : META_LEAD_SCOPES.filter((s) => !c.permissions.includes(s));
  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer font-medium">Receber leads dos formulários de anúncio</summary>
      <p className="mt-2">URL do webhook: <code className={codeCls}>{appUrl()}/api/webhooks/{google ? `google-leads/${c.id}` : "meta-leads"}</code></p>
      {google ? (
        <>
          <p className="mt-1">Chave (não compartilhe): <code className={codeCls}>{googleLeadKey(c.id, c.config.leadKeyVersion)}</code></p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>No Google Ads, abra o recurso de formulário de lead da campanha.</li>
            <li>Em &quot;Opções de entrega de leads&quot; (integração por webhook), cole a URL e a chave acima.</li>
            <li>Inclua no formulário nome, telefone, e-mail e nome da empresa.</li>
            <li>Envie os dados de teste e salve. O teste aparece abaixo como recebido e não cria oportunidade.</li>
          </ol>
          <form action={rotateLeadKey} className="mt-2"><input type="hidden" name="id" value={c.id} /><button className={ghostCls}>Gerar nova chave</button></form>
        </>
      ) : (
        <>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>Salve o ID da Página na configuração acima.</li>
            <li><a className="underline" href={`/api/oauth/meta?connection=${c.id}&leads=1`}>Autorizar com leads</a> (o app da Meta precisa ter essas permissões).</li>
            <li>No app da Meta, em Webhooks, escolha o objeto Page, informe a URL acima e o valor de META_LEADS_VERIFY_TOKEN, e assine o campo leadgen.</li>
            <li>No Graph API Explorer, com o app selecionado e o token da Página: POST <code className={codeCls}>{c.config.pageId || "ID_DA_PAGINA"}/subscribed_apps?subscribed_fields=leadgen</code></li>
            <li>Teste em developers.facebook.com/tools/lead-ads-testing.</li>
          </ol>
          {!!missing.length && <p className="mt-2 text-red-900">Permissões de leads ainda não concedidas: {missing.join(", ")}.</p>}
          <p className="mt-1 text-stone-600">A autorização da Meta expira em cerca de 60 dias; depois disso, autorize de novo.</p>
        </>
      )}
      <p className="mt-2 text-stone-600">Último recebimento (qualquer conta): {last ?? "nenhum"}</p>
    </details>
  );
}

function ConfigFields({ provider, config }: { provider: string; config: Record<string, string> }) {
  return FIELDS[provider].map(([key, label]) => (
    <Field key={key} label={label}><input name={key} defaultValue={config[key]} className={inputCls} /></Field>
  ));
}

export default async function Page({ searchParams }: {
  searchParams: Promise<{ q?: string; status?: string; p?: string; ok?: string; erro?: string }>;
}) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const page = Math.max(1, Number(sp.p) || 1);
  let query = supabase.from("connections").select("*").eq("workspace_id", workspace.id)
    .in("provider", ["google_ads", "instagram_ads"]).order("display_name").range((page - 1) * SIZE, page * SIZE);
  if (sp.q) query = query.ilike("display_name", `%${sp.q.replace(/[\\%_]/g, "\\$&")}%`);
  if (sp.status) query = query.eq("status", sp.status);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const owner = role === "owner";
  // webhook_events não tem política de RLS: leitura no servidor, filtrada pelo workspace.
  const lastLead = async (provider: string) => {
    const { data } = await adminClient().from("webhook_events").select("received_at,payload")
      .eq("workspace_id", workspace.id).eq("provider", provider).order("received_at", { ascending: false }).limit(1);
    const e = data?.[0];
    return e ? `${date(e.received_at, workspace.timezone)}${(e.payload as { test?: boolean }).test ? " (teste)" : ""}` : undefined;
  };
  const last: Record<string, string | undefined> = owner
    ? { google_ads: await lastLead("google_lead"), instagram_ads: await lastLead("meta_lead") } : {};
  return (
    <>
      <PageHeader title="Contas de anúncios" hint="Tokens são guardados cifrados e nunca exibidos.">
        <Link className={ghostCls} href="/anuncios">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <input name="q" defaultValue={sp.q} placeholder="Buscar conta" aria-label="Buscar" className={inputCls + " md:w-64"} />
        <select name="status" defaultValue={sp.status ?? ""} aria-label="Status" className={inputCls + " md:w-52"}>
          <option value="">Todos os status</option>
          {Object.entries(CONNECTION_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      <div className="space-y-4">
        {!data.length && <Empty>Nenhuma conta cadastrada.</Empty>}
        {data.slice(0, SIZE).map((c) => (
          <Card key={c.id} title={`${PROVIDER[c.provider]}: ${c.display_name} (${c.external_account_id})`}>
            <p className="flex flex-wrap gap-2 text-sm">
              <Badge tone={c.status === "connected" ? "good" : c.status === "error" ? "bad" : "warn"}>{CONNECTION_STATUS[c.status]}</Badge>
              {c.config.currency && <Badge>{c.config.currency} · {c.config.timezone}</Badge>}
              <span>Verificada: {date(c.last_checked_at, workspace.timezone)}</span>
            </p>
            {!!c.permissions.length && <p className="mt-1 break-all text-xs text-stone-600">Permissões: {c.permissions.join(", ")}</p>}
            {c.last_error && <p className="mt-1 text-sm text-red-900">{c.last_error}</p>}
            {owner && (
              <>
                <form action={updateConnection} className="mt-3 grid gap-3 md:grid-cols-2">
                  <input type="hidden" name="id" value={c.id} />
                  <ConfigFields provider={c.provider} config={c.config} />
                  <div><button className={ghostCls}>Salvar configuração</button></div>
                </form>
                <div className="mt-3 flex flex-wrap gap-2">
                  <a className={buttonCls} href={`/api/oauth/${c.provider === "google_ads" ? "google" : "meta"}?connection=${c.id}`}>
                    {c.status === "connected" ? "Autorizar novamente" : "Autorizar acesso"}
                  </a>
                  <form action={testConnection}><input type="hidden" name="id" value={c.id} /><button className={ghostCls}>Verificar saúde</button></form>
                  <form action={disconnect}><input type="hidden" name="id" value={c.id} /><button className={ghostCls}>Desativar e apagar token</button></form>
                </div>
                <LeadSetup c={c} last={last[c.provider]} />
              </>
            )}
          </Card>
        ))}
        <Pagination page={page} hasNext={data.length > SIZE} base={`/anuncios/conexoes?${new URLSearchParams({ q: sp.q ?? "", status: sp.status ?? "" })}`} />
        {owner && (["google_ads", "instagram_ads"] as const).map((provider) => (
          <Card key={provider} title={`Cadastrar conta ${PROVIDER[provider]}`}>
            <form action={createConnection} className="grid gap-3 md:grid-cols-2">
              <input type="hidden" name="provider" value={provider} />
              <Field label="Nome"><input name="name" required className={inputCls} /></Field>
              <Field label="ID da conta de anúncios"><input name="account" required className={inputCls} /></Field>
              <ConfigFields provider={provider} config={{}} />
              <div><button className={buttonCls}>Cadastrar</button></div>
            </form>
          </Card>
        ))}
      </div>
    </>
  );
}
