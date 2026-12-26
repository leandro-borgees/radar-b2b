import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl } from "@/lib/format";
import { flag } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { SyncedExternal } from "./synced-external";
import { listExternalCampaigns, type ExternalCampaign } from "@/modules/ads/external";
import { createCampaign } from "./actions";
import { CHANNEL, STATUS } from "./labels";

const SIZE = 20;

export default async function Page({ searchParams }: {
  searchParams: Promise<{ q?: string; canal?: string; status?: string; p?: string; externas?: string; ok?: string; erro?: string }>;
}) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const page = Math.max(1, Number(sp.p) || 1);
  let query = supabase.from("campaigns").select("id,name,channel,status,daily_budget_cents")
    .eq("workspace_id", workspace.id).order("created_at", { ascending: false }).range((page - 1) * SIZE, page * SIZE);
  if (sp.q) query = query.ilike("name", `%${sp.q.replace(/[\\%_]/g, "\\$&")}%`);
  if (sp.canal) query = query.eq("channel", sp.canal);
  if (sp.status) query = query.eq("status", sp.status);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const accounts = (await supabase.from("connections").select("id,display_name").eq("workspace_id", workspace.id)
    .in("provider", ["google_ads", "instagram_ads"]).eq("status", "connected")).data ?? [];
  let external: ExternalCampaign[] | null = null;
  let externalError = "";
  if (sp.externas && accounts.some((a) => a.id === sp.externas)) {
    try {
      external = await listExternalCampaigns(adminClient(), workspace.id, sp.externas);
    } catch (e) {
      externalError = e instanceof Error ? e.message : String(e);
    }
  }
  const base = `/anuncios?${new URLSearchParams({ q: sp.q ?? "", canal: sp.canal ?? "", status: sp.status ?? "" })}`;
  return (
    <>
      <PageHeader title="Anúncios" hint="Somente Google (Busca) e Instagram.">
        <div className="flex flex-wrap gap-2">
          <Link className={ghostCls} href="/anuncios/conexoes">Contas</Link>
          <Link className={ghostCls} href="/anuncios/metricas">Desempenho e conversões</Link>
          <Link className={ghostCls} href="/anuncios/funil">Funil até o pedido</Link>
          <Link className={ghostCls} href="/anuncios/recomendacoes">Recomendações</Link>
          <Link className={ghostCls} href="/anuncios/autorizacoes">Autorizações</Link>
        </div>
      </PageHeader>
      <Flash params={sp} />
      {!flag("ALLOW_LIVE_ADS") && <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">Modo simulação: nada é publicado nem gasta verba.</p>}
      {(role === "owner" || role === "media") && (
        <Card title="Novo rascunho">
          <form action={createCampaign} className="grid gap-3 md:grid-cols-4 md:items-end">
            <Field label="Canal">
              <select name="channel" className={inputCls}>
                <option value="google_search">Google Busca</option>
                <option value="instagram">Instagram</option>
              </select>
            </Field>
            <Field label="Nome"><input name="name" required className={inputCls} /></Field>
            <Field label="Orçamento diário (R$)"><input name="budget" required inputMode="decimal" className={inputCls} /></Field>
            <button className={buttonCls}>Criar</button>
          </form>
        </Card>
      )}
      <form className="my-4 flex flex-wrap gap-2">
        <input name="q" defaultValue={sp.q} placeholder="Buscar por nome" aria-label="Buscar" className={inputCls + " md:w-64"} />
        <select name="canal" defaultValue={sp.canal ?? ""} aria-label="Canal" className={inputCls + " md:w-44"}>
          <option value="">Todos os canais</option>
          {Object.entries(CHANNEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select name="status" defaultValue={sp.status ?? ""} aria-label="Status" className={inputCls + " md:w-44"}>
          <option value="">Todos os status</option>
          {Object.entries(STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {data.length ? (
        <Table head={["Campanha", "Canal", "Status", "Verba diária"]}>
          {data.slice(0, SIZE).map((c) => (
            <tr key={c.id}>
              <td><Link className="underline" href={`/anuncios/${c.id}`}>{c.name}</Link></td>
              <td>{CHANNEL[c.channel]}</td>
              <td><Badge tone={c.status === "error" ? "bad" : c.status === "draft" ? "neutral" : "good"}>{STATUS[c.status]}</Badge></td>
              <td>{brl(c.daily_budget_cents)}</td>
            </tr>
          ))}
        </Table>
      ) : <Empty>Nenhuma campanha encontrada.</Empty>}
      <Pagination page={page} hasNext={data.length > SIZE} base={base} />
      <div className="mt-6">
        <Card title="Campanhas criadas fora do Radar">
          <p className="mb-2 text-sm text-stone-600">Somente leitura, consultadas na hora. Não entram nos limites de verba nem podem ser alteradas por aqui.</p>
          {accounts.length ? (
            <form className="flex flex-wrap gap-2">
              <select name="externas" defaultValue={sp.externas} aria-label="Conta" className={inputCls + " md:w-64"}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.display_name}</option>)}
              </select>
              <button className={ghostCls}>Consultar</button>
            </form>
          ) : <p className="text-sm">Nenhuma conta de anúncios conectada (não configurado).</p>}
          {externalError && <p role="alert" className="mt-2 text-sm text-red-900">{externalError}</p>}
          {!external && <SyncedExternal supabase={supabase} ws={workspace.id} />}
          {external && (external.length ? (
            <Table head={["Campanha", "ID", "Situação", "Verba diária"]}>
              {external.map((c) => (
                <tr key={c.id}><td>{c.name}</td><td>{c.id}</td><td>{c.status}</td><td>{c.dailyBudgetCents === null ? "não informada" : brl(c.dailyBudgetCents)}</td></tr>
              ))}
            </Table>
          ) : <Empty>Nenhuma campanha fora do Radar nesta conta.</Empty>)}
        </Card>
      </div>
    </>
  );
}
