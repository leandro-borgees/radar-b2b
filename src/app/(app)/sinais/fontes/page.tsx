import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { fairLeadDays } from "@/modules/intel/rules";
import { suggestionOf } from "@/modules/intel/sources";
import { addSource, collectNow, decideSuggestion, findSources, removeSource, setFairLead, updateSource } from "./actions";

export const maxDuration = 120;

type Source = {
  id: string; kind: "rss" | "page" | "pncp" | "search"; name: string; url: string | null; terms_url: string | null;
  collection_allowed: boolean; enabled: boolean; frequency_hours: number; last_run_at: string | null; next_run_at: string | null;
  health: "never_run" | "ok" | "error" | "disabled"; last_error: string | null; last_stats: Record<string, number>; config: unknown;
};
const KIND = { rss: "Feed RSS/Atom", page: "Página (links)", pncp: "PNCP (compras públicas)", search: "Busca" };
const HEALTH = { never_run: ["Nunca executada", "neutral"], ok: ["Funcionando", "good"], error: ["Falhou", "bad"], disabled: ["Bloqueada pelo site", "bad"] } as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const manager = role === "owner" || role === "commercial_manager";
  const { data, error } = await supabase.from("signal_sources")
    .select("id,kind,name,url,terms_url,collection_allowed,enabled,frequency_hours,last_run_at,next_run_at,health,last_error,last_stats,config")
    .eq("workspace_id", workspace.id).order("name").limit(500);
  if (error) throw new Error(error.message);
  const all = data as Source[];
  const sources = all.filter((s) => (suggestionOf(s.config)?.status ?? "approved") === "approved");
  const suggested = all.flatMap((s) => {
    const meta = suggestionOf(s.config);
    return meta && meta.status !== "approved" ? [{ ...s, meta }] : [];
  }).sort((a, b) => (a.meta.status === b.meta.status ? b.meta.priority - a.meta.priority : a.meta.status === "pending" ? -1 : 1));
  const tz = workspace.timezone;

  return (
    <>
      <PageHeader title="Fontes de sinais" hint="Só coleta o que estiver permitido e ligado">
        <Link className={ghostCls} href="/sinais">Voltar aos sinais</Link>
      </PageHeader>
      <Flash params={params} />
      {manager && (
        <form action={findSources} className="mb-4 flex flex-wrap items-center gap-3 text-sm">
          <button className={ghostCls}>Procurar fontes novas</button>
          <span className="text-stone-600">Usa uma pesquisa paga da cota. Nada é coletado sem aprovação.</span>
        </form>
      )}
      {suggested.length > 0 && (
        <Card title="Fontes sugeridas">
          <ul className="space-y-3 text-sm">
            {suggested.map((s) => (
              <li key={s.id} className="rounded-md border border-stone-200 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{s.name}</p>
                  <Badge>{s.meta.category}</Badge>
                  <Badge tone={s.meta.status === "pending" ? "warn" : "neutral"}>{s.meta.status === "pending" ? "Aguardando revisão" : "Rejeitada"}</Badge>
                  <Badge tone={HEALTH[s.health][1]}>{s.health === "never_run" ? "Página acessível" : HEALTH[s.health][0]}</Badge>
                </div>
                {s.url && <p className="break-all"><a className="underline" href={s.url} target="_blank" rel="noreferrer">{s.url}</a></p>}
                <p className="text-stone-600">
                  {s.meta.reason} Confiança {s.meta.confidence} · prioridade {s.meta.priority}
                  {s.meta.segment && ` · ${s.meta.segment}`}{s.meta.region && ` · ${s.meta.region}`} · a cada {s.frequency_hours} h
                  · verificada em {date(s.meta.verifiedAt, tz)} · {s.meta.permission}
                  {s.meta.costMicros !== null && ` · custo estimado US$ ${(s.meta.costMicros / 1e6).toFixed(3)}`}
                </p>
                {s.meta.evidence && <p className="text-stone-600">Evidência: {s.meta.evidence}</p>}
                {s.last_error && <p className="text-red-900">{s.last_error}</p>}
                {manager && (
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    {s.health !== "disabled" && (
                      <form action={decideSuggestion} className="flex flex-wrap items-center gap-3">
                        <input type="hidden" name="id" value={s.id} /><input type="hidden" name="decision" value="approve" />
                        <label className="flex items-center gap-1"><input type="checkbox" name="terms_checked" required />Conferi os termos; coleta automática permitida</label>
                        <button className={buttonCls}>Aprovar</button>
                      </form>
                    )}
                    {s.meta.status === "pending" && (
                      <form action={decideSuggestion}>
                        <input type="hidden" name="id" value={s.id} /><input type="hidden" name="decision" value="reject" />
                        <button className={ghostCls}>Rejeitar</button>
                      </form>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {!sources.length ? <Empty>Nenhuma fonte cadastrada.</Empty> : (
        <ul className="space-y-2">
          {sources.map((s) => (
            <li key={s.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">{s.name}</p>
                <Badge>{KIND[s.kind]}</Badge>
                <Badge tone={HEALTH[s.health][1]}>{HEALTH[s.health][0]}</Badge>
                <Badge tone={s.enabled && s.collection_allowed ? "good" : "warn"}>{s.enabled && s.collection_allowed ? "Coleta programada" : "Desligada"}</Badge>
              </div>
              {s.url && <p className="break-all"><a className="underline" href={s.url} target="_blank" rel="noreferrer">{s.url}</a></p>}
              <p className="text-stone-600">
                Termos: {s.terms_url ? <a className="underline" href={s.terms_url} target="_blank" rel="noreferrer">abrir</a> : "não informados"} ·
                última execução: {s.last_run_at ? date(s.last_run_at, tz) : "nunca"}{s.next_run_at && ` · próxima: ${date(s.next_run_at, tz)}`}
              </p>
              {typeof s.last_stats.items === "number" && (
                <p className="text-stone-600">
                  Último resultado: {s.last_stats.items} itens, {s.last_stats.matched} com indício, {s.last_stats.unnamed} sem empresa identificada, {s.last_stats.added} sinais novos.
                </p>
              )}
              {s.last_error && <p role="alert" className="mt-1 text-red-900">Falha: {s.last_error}</p>}
              <div className="mt-2 flex flex-wrap items-end gap-3">
                {s.kind !== "search" && s.collection_allowed && (
                  <form action={collectNow}><input type="hidden" name="id" value={s.id} />
                    <button className={buttonCls}>{s.health === "error" || s.health === "disabled" ? "Reprocessar" : "Coletar agora"}</button></form>
                )}
                {manager && (
                  <>
                    <form action={updateSource} className="flex flex-wrap items-center gap-3">
                      <input type="hidden" name="id" value={s.id} />
                      <label className="flex items-center gap-1"><input type="checkbox" name="collection_allowed" defaultChecked={s.collection_allowed} />Coleta permitida</label>
                      <label className="flex items-center gap-1"><input type="checkbox" name="enabled" defaultChecked={s.enabled} />Ligada</label>
                      <label className="flex items-center gap-1">A cada <input className={inputCls + " !w-20"} type="number" name="frequency_hours" min={1} max={720} defaultValue={s.frequency_hours} /> h</label>
                      <button className={ghostCls}>Salvar</button>
                    </form>
                    <form action={removeSource}><input type="hidden" name="id" value={s.id} /><button className={ghostCls}>Excluir</button></form>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {manager && (
        <div className="mt-6 space-y-4">
          <Card title="Nova fonte">
            <form action={addSource} className="grid gap-3 sm:grid-cols-2">
              <Field label="Tipo">
                <select className={inputCls} name="kind" required defaultValue="rss">
                  <option value="rss">{KIND.rss}</option><option value="page">{KIND.page}</option><option value="pncp">{KIND.pncp}</option>
                </select>
              </Field>
              <Field label="Nome"><input className={inputCls} name="name" required minLength={2} maxLength={120} /></Field>
              <Field label="Endereço (não se aplica ao PNCP)"><input className={inputCls} type="url" name="url" /></Field>
              <Field label="Link dos termos ou da autorização"><input className={inputCls} type="url" name="terms_url" /></Field>
              <Field label="Empresa (se a fonte é de uma só empresa)"><input className={inputCls} name="companyName" maxLength={200} /></Field>
              <Field label="Cidade (se todas as notícias são de uma cidade)"><input className={inputCls} name="city" maxLength={80} /></Field>
              <Field label="Seletor dos itens (só para página; vazio = links)"><input className={inputCls} name="selector" maxLength={120} /></Field>
              <Field label="Frequência em horas"><input className={inputCls} type="number" name="frequency_hours" min={1} max={720} defaultValue={24} required /></Field>
              <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="collection_allowed" />Conferi os termos e há permissão para coleta automática</label>
              <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="enabled" />Ligar a coleta programada</label>
              <button className={buttonCls + " justify-self-start"}>Salvar fonte</button>
            </form>
            <p className="mt-2 text-sm text-stone-600">
              Itens de feed ou página entram em &quot;Revisar&quot;. A varredura diária do PNCP já acontece; cadastrar a fonte PNCP desligada a interrompe.
              Lista de expositores se cadastra em <Link className="underline" href="/radar/fontes">Radar de eventos &gt; Fontes</Link>.
            </p>
          </Card>
          {role === "owner" && (
            <Card title="Antecedência para feiras">
              <form action={setFairLead} className="flex flex-wrap items-end gap-3">
                <Field label="Começar a abordar quantos dias antes (sugerido 60 a 90)">
                  <input className={inputCls} type="number" name="fair_lead_days" min={1} max={365} required defaultValue={fairLeadDays(workspace.commercial_rules)} />
                </Field>
                <button className={ghostCls}>Salvar</button>
              </form>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
