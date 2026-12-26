import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { flag } from "@/lib/env";
import { brl, date, today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { loadFreshness } from "@/modules/ads/freshness";
import { searchTerms, type Term } from "@/modules/ads/import";
import { summarize } from "@/modules/ads/metrics";
import { importApi, importCsv } from "../actions";
import { Freshness } from "../freshness";
import { CHANNEL } from "../labels";

const SIZE = 20;
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const MAX_ROWS = 20_000;
const EVENT_STATUS: Record<string, string> = { pending: "Pendente", accepted: "Aceito", rejected: "Rejeitado", skipped: "Ignorado" };
const KIND: Record<string, string> = { qualified_quote: "Cotação qualificada", sale_won: "Venda" };
const money = (cents: number, currency: string) =>
  currency === "BRL" ? brl(cents) : new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(cents / 100);
const isDay = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

export default async function Page({ searchParams }: {
  searchParams: Promise<{ de?: string; ate?: string; canal?: string; q?: string; p?: string; situacao?: string; termos?: string; ok?: string; erro?: string }>;
}) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const until = isDay(sp.ate) ?? today(workspace.timezone);
  const since = isDay(sp.de) ?? today(workspace.timezone, daysAgo(29));
  const page = Math.max(1, Number(sp.p) || 1);

  type Row = Parameters<typeof summarize>[0][number];
  const rows: Row[] = [];
  for (let from = 0; from < MAX_ROWS; from += 1000) {
    let q = supabase.from("ad_metrics").select("channel,campaign_external_id,currency,cost_cents,impressions,clicks,source")
      .eq("workspace_id", workspace.id).gte("day", since).lte("day", until).order("id").range(from, from + 999);
    if (sp.canal) q = q.eq("channel", sp.canal);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    rows.push(...(data as Row[]));
    if (data.length < 1000) break;
  }
  const [campaigns, connections, events] = await Promise.all([
    supabase.from("campaigns").select("name,external_id").eq("workspace_id", workspace.id).not("external_id", "is", null),
    supabase.from("connections").select("id,provider,display_name").eq("workspace_id", workspace.id)
      .in("provider", ["google_ads", "instagram_ads"]).eq("status", "connected"),
    (() => {
      let q = supabase.from("conversion_events").select("id,provider,kind,status,detail,value_cents,occurred_at")
        .eq("workspace_id", workspace.id).order("occurred_at", { ascending: false }).limit(50);
      if (sp.situacao) q = q.eq("status", sp.situacao);
      return q;
    })(),
  ]);
  const names = new Map(campaigns.data?.map((c) => [c.external_id as string, c.name as string]));
  const totals = summarize(rows).filter((t) =>
    !sp.q || (names.get(t.campaign) ?? t.campaign).toLowerCase().includes(sp.q.toLowerCase()));
  const editor = role === "owner" || role === "media";
  const google = connections.data?.filter((c) => c.provider === "google_ads") ?? [];

  let terms: Term[] | null = null;
  let termsError = "";
  if (sp.termos && google.some((c) => c.id === sp.termos)) {
    try {
      terms = await searchTerms(adminClient(), workspace.id, sp.termos, since, until);
    } catch (e) {
      termsError = e instanceof Error ? e.message : String(e);
    }
  }
  const base = `/anuncios/metricas?${new URLSearchParams({ de: since, ate: until, canal: sp.canal ?? "", q: sp.q ?? "" })}`;

  return (
    <>
      <PageHeader title="Desempenho e conversões" hint={`${date(since)} a ${date(until)}. Dias no fuso de cada conta.`}>
        <Link className={ghostCls} href="/anuncios">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <input type="date" name="de" defaultValue={since} aria-label="De" className={inputCls + " md:w-44"} />
        <input type="date" name="ate" defaultValue={until} aria-label="Até" className={inputCls + " md:w-44"} />
        <select name="canal" defaultValue={sp.canal ?? ""} aria-label="Canal" className={inputCls + " md:w-44"}>
          <option value="">Todos os canais</option>
          {Object.entries(CHANNEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <input name="q" defaultValue={sp.q} placeholder="Campanha" aria-label="Campanha" className={inputCls + " md:w-56"} />
        <button className={ghostCls}>Filtrar</button>
      </form>
      <Freshness rows={await loadFreshness(supabase, workspace.id, today(workspace.timezone))} timeZone={workspace.timezone} />
      {rows.length >= MAX_ROWS && <p className="mb-2 text-sm text-amber-900">Totais incompletos: reduza o período.</p>}
      {totals.length ? (
        <Table head={["Campanha", "Canal", "Custo", "Impressões", "Cliques", "Fonte"]}>
          {totals.slice((page - 1) * SIZE, page * SIZE).map((t) => (
            <tr key={`${t.channel}${t.campaign}${t.currency}`}>
              <td>{names.get(t.campaign) ?? t.campaign}</td>
              <td>{CHANNEL[t.channel]}</td>
              <td>{money(t.cost, t.currency)}</td>
              <td>{t.impressions.toLocaleString("pt-BR")}</td>
              <td>{t.clicks.toLocaleString("pt-BR")}</td>
              <td>{t.sources.map((s) => ({ api: "API", file: "Arquivo", demo: "Demonstração" })[s]).join(", ")}</td>
            </tr>
          ))}
        </Table>
      ) : <Empty>Sem métricas no período.</Empty>}
      <Pagination page={page} hasNext={totals.length > page * SIZE} base={base} />

      <div className="mt-6 space-y-4">
        {editor && (
          <Card title="Importar por API">
            {connections.data?.length ? (
              <form action={importApi} className="grid gap-3 md:grid-cols-4 md:items-end">
                <Field label="Conta">
                  <select name="connection" className={inputCls}>
                    {connections.data.map((c) => <option key={c.id} value={c.id}>{c.display_name}</option>)}
                  </select>
                </Field>
                <Field label="De"><input type="date" name="since" defaultValue={since} className={inputCls} /></Field>
                <Field label="Até"><input type="date" name="until" defaultValue={until} className={inputCls} /></Field>
                <button className={buttonCls}>Importar</button>
              </form>
            ) : <p className="text-sm text-stone-600">Nenhuma conta conectada.</p>}
          </Card>
        )}
        {editor && (
          <Card title="Importar CSV">
            <p className="mb-2 text-sm text-stone-600">Colunas: data, campanha_id, custo, impressoes, cliques e, se houver, criativo.</p>
            <form action={importCsv} className="grid gap-3 md:grid-cols-3 md:items-end">
              <Field label="Canal">
                <select name="channel" className={inputCls}>
                  {Object.entries(CHANNEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Field>
              <Field label="Moeda"><input name="currency" defaultValue="BRL" className={inputCls} /></Field>
              <Field label="Fuso"><input name="timezone" defaultValue={workspace.timezone} className={inputCls} /></Field>
              <Field label="Arquivo"><input type="file" name="file" accept=".csv,text/csv" required className={inputCls} /></Field>
              <button className={buttonCls}>Importar</button>
            </form>
          </Card>
        )}
        <Card title="Termos de pesquisa (Google)">
          <p className="mb-2 text-sm text-stone-600">Só o agregado que o Google disponibiliza (até 100 termos); termos omitidos pela plataforma não aparecem.</p>
          {google.length ? (
            <form className="flex flex-wrap gap-2">
              <input type="hidden" name="de" value={since} /><input type="hidden" name="ate" value={until} />
              <select name="termos" defaultValue={sp.termos} aria-label="Conta Google" className={inputCls + " md:w-64"}>
                {google.map((c) => <option key={c.id} value={c.id}>{c.display_name}</option>)}
              </select>
              <button className={ghostCls}>Consultar</button>
            </form>
          ) : <p className="text-sm">Nenhuma conta Google conectada.</p>}
          {termsError && <p className="mt-2 text-sm text-red-900">{termsError}</p>}
          {terms && (terms.length ? (
            <Table head={["Termo", "Campanha", "Cliques", "Impressões", "Custo"]}>
              {terms.map((t) => (
                <tr key={`${t.campaign}|${t.term}`}>
                  <td>{t.term}</td><td>{t.campaign}</td><td>{t.clicks}</td><td>{t.impressions}</td>
                  <td>{(t.costCents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}</td>
                </tr>
              ))}
            </Table>
          ) : <Empty>Sem termos no período.</Empty>)}
        </Card>
        <Card title="Conversões enviadas às plataformas">
          <p className="mb-2 text-sm text-stone-600">
            &quot;Aceito&quot; significa que a plataforma recebeu o evento, não que atribuiu uma conversão.
            {!flag("ALLOW_LIVE_CONVERSIONS") && " Envio real desligado: simulação, nada é enviado."}
          </p>
          <form className="mb-2 flex gap-2">
            <select name="situacao" defaultValue={sp.situacao ?? ""} aria-label="Situação" className={inputCls + " md:w-52"}>
              <option value="">Todas</option>
              {Object.entries(EVENT_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <button className={ghostCls}>Filtrar</button>
          </form>
          {events.data?.length ? (
            <Table head={["Data", "Evento", "Destino", "Valor", "Situação", "Detalhe"]}>
              {events.data.map((e) => (
                <tr key={e.id}>
                  <td>{date(e.occurred_at, workspace.timezone)}</td>
                  <td>{KIND[e.kind]}</td>
                  <td>{e.provider === "google" ? "Google" : "Meta"}</td>
                  <td>{e.value_cents === null ? "—" : brl(e.value_cents)}</td>
                  <td><Badge tone={e.status === "accepted" ? "good" : e.status === "rejected" ? "bad" : "warn"}>{EVENT_STATUS[e.status]}</Badge></td>
                  <td>{e.detail}</td>
                </tr>
              ))}
            </Table>
          ) : <Empty>Nenhum evento de conversão.</Empty>}
        </Card>
      </div>
    </>
  );
}
