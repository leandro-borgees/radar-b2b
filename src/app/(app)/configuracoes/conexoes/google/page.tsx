import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { SERVICES, type Service } from "@/modules/connectors/google";
import { clientFromEnv } from "@/modules/connectors/jobs";
import { isSheet, listAvailable, missingTable, type Available, type Connector, type Resource } from "@/modules/connectors/service";
import { Back } from "../../back";
import { createItemTask, disconnectConnector, dropResource, saveLink, selectResource, syncNow } from "./actions";

type Item = {
  id: string; kind: string; title: string; occurred_at: string | null; company_id: string | null; opportunity_id: string | null;
  removed_at: string | null; data: { from?: string; snippet?: string; mimeType?: string; location?: string };
};

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; escolher?: string; busca?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const owner = role === "owner";
  const ws = workspace.id;
  const [conns, resources, items, companies, opportunities] = await Promise.all([
    supabase.from("connections").select("id,workspace_id,provider,display_name,status,permissions,last_checked_at,last_error")
      .eq("workspace_id", ws).in("provider", Object.keys(SERVICES)),
    supabase.from("connector_resources").select("*").eq("workspace_id", ws).order("name"),
    supabase.from("connector_items").select("id,kind,title,occurred_at,company_id,opportunity_id,removed_at,data")
      .eq("workspace_id", ws).order("occurred_at", { ascending: false }).limit(50),
    supabase.from("companies").select("id,name").eq("workspace_id", ws).order("name").limit(500),
    supabase.from("opportunities").select("id,title").eq("workspace_id", ws).order("created_at", { ascending: false }).limit(200),
  ]);
  if (missingTable(resources.error)) {
    return <><PageHeader title="Gmail, Drive e Agenda"><Back /></PageHeader><Empty>Aplique a migração 0039 para usar os conectores.</Empty></>;
  }
  if (resources.error) throw new Error(resources.error.message);
  const configured = Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET);
  const list = (conns.data ?? []) as Connector[];
  const picking = owner && configured ? list.find((c) => c.id === sp.escolher && c.status !== "disabled") : undefined;
  let options: Available[] = [], pickError = "";
  if (picking) {
    try { options = await listAvailable(adminClient(), picking, { fetch, client: clientFromEnv() }, sp.busca); }
    catch (e) { pickError = e instanceof Error ? e.message : "Falha ao listar."; }
  }
  return (
    <>
      <PageHeader title="Gmail, Drive e Agenda" hint="Somente leitura, e só do que você selecionar."><Back /></PageHeader>
      <Flash params={sp} />
      {!configured && <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
        Não configurado: faltam as credenciais OAuth do Google no servidor. Para planilhas, use a{" "}
        <Link className="underline" href="/catalogo/pendencias">importação manual</Link>.</p>}
      <div className="mb-6 grid gap-3 md:grid-cols-3">
        {(Object.keys(SERVICES) as Service[]).map((service) => {
          const conn = list.find((c) => c.provider === service);
          const connected = conn && (conn.status === "connected" || conn.status === "error");
          const mine = (resources.data as Resource[]).filter((r) => r.connection_id === conn?.id);
          return (
            <Card key={service} title={SERVICES[service].label}>
              <div className="space-y-2 text-sm">
                <p><Badge tone={conn?.status === "connected" ? "good" : conn?.status === "error" ? "bad" : "warn"}>
                  {conn?.status === "connected" ? "Conectada" : conn?.status === "error" ? "Com erro" : configured ? "Não conectada" : "Não configurada"}</Badge></p>
                {connected && <>
                  <p>Conta: {conn.display_name}</p>
                  <p className="break-all text-xs text-stone-600">Permissões: {conn.permissions.map((p) => p.split("/auth/")[1] ?? p).join(", ")}</p>
                  <p className="text-xs text-stone-600">Última verificação: {date(conn.last_checked_at, workspace.timezone)}</p>
                  {conn.last_error && <p className="text-xs text-red-900">{conn.last_error}</p>}
                  <ul className="space-y-1">
                    {mine.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-2">
                        <span>{r.name}{r.last_error && <span className="block text-xs text-red-900">{r.last_error}</span>}</span>
                        {owner && <form action={dropResource}><input type="hidden" name="resource_id" value={r.id} />
                          <button className={ghostCls} aria-label={`Remover ${r.name}`}>Remover</button></form>}
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap gap-2">
                    {owner && <Link className={ghostCls} href={`?escolher=${conn.id}`}>Selecionar {SERVICES[service].resources}</Link>}
                    <form action={syncNow}><input type="hidden" name="connection_id" value={conn.id} /><button className={ghostCls}>Sincronizar</button></form>
                  </div>
                </>}
                {owner && configured && <a className={connected ? ghostCls : buttonCls} href={`/api/oauth/connectors?servico=${service}`}>
                  {connected ? "Autorizar de novo" : "Conectar"}</a>}
                {owner && connected && <form action={disconnectConnector}>
                  <input type="hidden" name="connection_id" value={conn.id} />
                  <button className={ghostCls}>Desconectar e apagar o que foi lido</button></form>}
              </div>
            </Card>
          );
        })}
      </div>
      {picking && (
        <div className="mb-6">
          <Card title={`Selecionar em ${SERVICES[picking.provider].label}`}>
            {picking.provider === "google_drive" && (
              <form className="mb-3 flex gap-2">
                <input type="hidden" name="escolher" value={picking.id} />
                <input className={inputCls} name="busca" defaultValue={sp.busca} placeholder="Buscar por nome" aria-label="Buscar por nome" />
                <button className={ghostCls}>Buscar</button>
              </form>
            )}
            {pickError && <p role="alert" className="text-sm text-red-900">{pickError}</p>}
            <ul className="space-y-1 text-sm">
              {options.map((o) => (
                <li key={o.external_id} className="flex items-center justify-between gap-2">
                  <span>{o.name}{o.kind === "folder" ? " (pasta)" : ""}</span>
                  <form action={selectResource}>
                    <input type="hidden" name="connection_id" value={picking.id} />
                    <input type="hidden" name="external_id" value={o.external_id} />
                    <input type="hidden" name="search" value={sp.busca ?? ""} />
                    <button className={ghostCls}>Permitir leitura</button>
                  </form>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
      <h2 className="mb-2 font-medium">Itens lidos</h2>
      {!items.data?.length ? <Empty>Nada sincronizado.</Empty> : (
        <Table head={["Item", "Data", "Vínculo", ""]}>
          {(items.data as Item[]).map((i) => (
            <tr key={i.id}>
              <td><strong>{i.title}</strong>
                <p className="text-xs text-stone-600">{i.data.from} {i.data.snippet ?? i.data.location ?? ""}</p>
                {i.removed_at && <Badge tone="warn">Removido ou sem acesso na origem</Badge>}</td>
              <td>{date(i.occurred_at, workspace.timezone)}</td>
              <td>
                <form action={saveLink} className="flex flex-wrap gap-1">
                  <input type="hidden" name="item_id" value={i.id} />
                  <select className={inputCls} name="company_id" defaultValue={i.company_id ?? ""} aria-label={`Empresa de ${i.title}`}>
                    <option value="">Sem empresa</option>
                    {companies.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  <select className={inputCls} name="opportunity_id" defaultValue={i.opportunity_id ?? ""} aria-label={`Oportunidade de ${i.title}`}>
                    <option value="">Sem oportunidade</option>
                    {opportunities.data?.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                  </select>
                  <button className={ghostCls}>Associar</button>
                </form>
              </td>
              <td>
                <form action={createItemTask}><input type="hidden" name="item_id" value={i.id} /><button className={ghostCls}>Criar tarefa</button></form>
                {!i.removed_at && isSheet(i.data.mimeType) && <Link className="text-sm underline" href={`/catalogo/pendencias?drive=${i.id}`}>Importar no catálogo</Link>}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
