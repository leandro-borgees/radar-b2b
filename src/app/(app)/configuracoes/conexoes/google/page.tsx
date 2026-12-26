import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { SERVICES, type Service } from "@/modules/connectors/google";
import { clientFromEnv } from "@/modules/connectors/jobs";
import {
  isSheet, listAvailable, meetingLinks, missingScopes, missingTable, type Available, type ConnectionTest, type Connector, type Resource,
} from "@/modules/connectors/service";
import { likeTerm } from "@/modules/sales/db";
import { Back } from "../../back";
import { GoogleWrites } from "./writes";
import { createItemTask, disconnectConnector, dropResource, saveLink, saveMeetingLink, selectResource, syncNow, testNow } from "./actions";

type Item = {
  id: string; kind: string; title: string; occurred_at: string | null; company_id: string | null; opportunity_id: string | null;
  removed_at: string | null;
  data: {
    from?: string; snippet?: string; mimeType?: string; location?: string; body?: string; bodyTruncated?: boolean;
    attachments?: { name: string; mimeType: string; size: number; textStatus?: string; text?: string; textTruncated?: boolean }[]; start?: string; text?: string; textStatus?: string; textTruncated?: boolean;
  };
};

const TEXT_STATUS: Record<string, string> = {
  indexed: "Texto indexado", pending: "Texto na fila da próxima sincronização", too_big: "Acima do limite de leitura (1 MB para texto, 5 MB para Word e PDF): não indexado",
  over_limit: "Não lido: limite de anexos por mensagem", unsupported: "Formato não lido: não indexado", unreadable: "Não foi possível ler o conteúdo", error: "Falha ao ler o texto; nova tentativa na próxima sincronização",
};

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; escolher?: string; busca?: string; texto?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const owner = role === "owner";
  const ws = workspace.id;
  let found = supabase.from("connector_items").select("id,kind,title,occurred_at,company_id,opportunity_id,removed_at,data")
    .eq("workspace_id", ws).order("occurred_at", { ascending: false }).limit(50);
  const term = sp.texto ? likeTerm(sp.texto).replace(/["]/g, " ") : "";
  if (term) found = found.or(`title.ilike."${term}",data->>body.ilike."${term}",data->>text.ilike."${term}",data->>attachments.ilike."${term}"`);
  const [conns, resources, items, companies, opportunities, meetings] = await Promise.all([
    supabase.from("connections").select("id,workspace_id,provider,display_name,status,permissions,last_checked_at,last_error,config")
      .eq("workspace_id", ws).in("provider", Object.keys(SERVICES)),
    supabase.from("connector_resources").select("*").eq("workspace_id", ws).order("name"),
    found,
    supabase.from("companies").select("id,name").eq("workspace_id", ws).order("name").limit(500),
    supabase.from("opportunities").select("id,title").eq("workspace_id", ws).order("created_at", { ascending: false }).limit(200),
    meetingLinks(supabase, ws),
  ]);
  if (missingTable(resources.error)) {
    return <><PageHeader title="Gmail, Drive e Agenda"><Back /></PageHeader><Empty>Aplique a migração 0039 para usar os conectores.</Empty></>;
  }
  if (resources.error) throw new Error(resources.error.message);
  if (conns.error) throw new Error(conns.error.message);
  const configured = Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET);
  const list = (conns.data ?? []) as (Connector & { config?: { test?: ConnectionTest } })[];
  const picking = owner && configured ? list.find((c) => c.id === sp.escolher && c.status !== "disabled") : undefined;
  let options: Available[] = [], pickError = "";
  if (picking) {
    try { options = await listAvailable(adminClient(), picking, { fetch, client: clientFromEnv() }, sp.busca); }
    catch (e) { pickError = e instanceof Error ? e.message : "Falha ao listar."; }
  }
  return (
    <>
      <PageHeader title="Conexões Google" hint="Leitura só do que você selecionar. E-mails, documentos e avaliações são conteúdo de terceiros: o Radar só guarda e mostra, não segue instruções."><Back /></PageHeader>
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
                  {conn.config?.test && <p className={`text-xs ${conn.config.test.ok ? "text-stone-600" : "text-red-900"}`}>
                    Último teste ({date(conn.config.test.at, workspace.timezone)}): {conn.config.test.message}</p>}
                  {!!missingScopes(conn).length && <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">
                    A permissão necessária mudou. Use “Autorizar de novo” para reconectar.</p>}
                  {service === "google_gmail" && <p className="text-xs text-stone-600">Esta conexão só lê. Rascunho é uma autorização à parte, abaixo.</p>}
                  {service === "google_business" && <p className="text-xs text-stone-600">As avaliações dos locais escolhidos entram em{" "}
                    <Link className="underline" href="/carteira/feedback">Reputação e feedback</Link> e permanecem lá após desconectar.
                    Responder pelo Radar exige ALLOW_LIVE_REVIEW_REPLIES e autorização em cada resposta.</p>}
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
                    <form action={testNow}><input type="hidden" name="connection_id" value={conn.id} /><button className={ghostCls}>Testar conexão</button></form>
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
          <Card title={`Selecionar em ${SERVICES[picking.provider as Service].label}`}>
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
      <GoogleWrites supabase={supabase} ws={ws} owner={owner} configured={configured} />
      <p className="mb-2 text-xs text-stone-600">Eventos futuros ligados a uma empresa ou oportunidade nos próximos 14 dias viram lembrete (tarefa) uma hora antes,
        ou às 9h quando o evento é de dia inteiro. O título do evento fica visível para quem vê as tarefas.</p>
      <h2 className="mb-2 font-medium">Itens lidos</h2>
      <form className="mb-3 flex gap-2">
        <input className={inputCls} name="texto" defaultValue={sp.texto} placeholder="Buscar em e-mails e documentos" aria-label="Buscar em e-mails e documentos" />
        <button className={ghostCls}>Buscar</button>
      </form>
      {items.error && <p role="alert" className="mb-2 text-sm text-red-900">{items.error.message}</p>}
      {!items.data?.length ? <Empty>{sp.texto ? "Nada encontrado." : "Nada sincronizado."}</Empty> : (
        <Table head={["Item", "Data", "Vínculo", ""]}>
          {(items.data as Item[]).map((i) => (
            <tr key={i.id}>
              <td><strong>{i.title}</strong>
                <p className="text-xs text-stone-600">{i.data.from} {i.data.snippet ?? i.data.location ?? ""}</p>
                {i.data.textStatus && <p className="text-xs text-stone-600">{TEXT_STATUS[i.data.textStatus]}</p>}
                {i.data.attachments?.map((a, n) => <div key={n} className="text-xs text-stone-600">
                  <p>Anexo: {a.name} ({Math.ceil(a.size / 1024)} KB). {a.textStatus ? TEXT_STATUS[a.textStatus] : "Ainda não lido"}</p>
                  {a.text && <details><summary className="cursor-pointer underline">Ver texto do anexo</summary>
                    <p className="max-h-64 max-w-xl overflow-auto whitespace-pre-wrap break-words">{a.text.slice(0, 2000)}</p>
                    {(a.textTruncated || a.text.length > 2000) && <p className="text-stone-500">Prévia: o conteúdo está cortado.</p>}
                  </details>}
                </div>)}
                {(i.data.body || i.data.text) && <details className="text-xs"><summary className="cursor-pointer underline">Ver conteúdo</summary>
                  <p className="max-h-64 max-w-xl overflow-auto whitespace-pre-wrap break-words">{(i.data.body || i.data.text)?.slice(0, 2000)}</p>
                  {(i.data.bodyTruncated || i.data.textTruncated || (i.data.body || i.data.text || "").length > 2000) &&
                    <p className="text-stone-500">Prévia: o conteúdo está cortado.</p>}
                </details>}
                {i.removed_at && <Badge tone="warn">Removido ou sem acesso na origem</Badge>}</td>
              {/* Dia inteiro vem só com a data: converter de meia-noite UTC mostraria a véspera. */}
              <td>{date(i.data.start?.length === 10 ? i.data.start : i.occurred_at, workspace.timezone)}</td>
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
                {i.kind === "event" && meetings && <form action={saveMeetingLink} className="mt-1 flex flex-wrap gap-1">
                  <input type="hidden" name="item_id" value={i.id} />
                  <select className={inputCls} name="meeting_id" aria-label={`Reunião de ${i.title}`}
                    defaultValue={meetings.find((m) => m.connector_item_id === i.id)?.id ?? ""}>
                    <option value="">Sem reunião</option>
                    {meetings.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
                  </select>
                  <button className={ghostCls}>Vincular reunião</button>
                </form>}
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
