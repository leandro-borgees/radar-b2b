import Link from "next/link";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { CHANNEL_CATALOG, channelDef, shownStatus, STATUS_LABEL, type ChannelStatus } from "@/modules/marketing/channels";
import { addInteraction, saveChannel, syncAttribution } from "../actions";

type Config = { channel: string; status: ChannelStatus; entry_method: string | null; monthly_cost_cents: number; link_url: string | null; notes: string | null };

export default async function Page({ searchParams }: {
  searchParams: Promise<{ q?: string; estado?: string; ok?: string; erro?: string }>;
}) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const manager = role === "owner" || role === "commercial_manager";
  const [configs, connections, opportunities, touches] = await Promise.all([
    supabase.from("channel_configs").select("channel,status,entry_method,monthly_cost_cents,link_url,notes").eq("workspace_id", workspace.id),
    supabase.from("connections").select("provider,status").eq("workspace_id", workspace.id),
    manager ? supabase.from("opportunities").select("id,title").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(100) : null,
    manager ? supabase.from("touchpoints").select("id,channel,kind,occurred_at").eq("workspace_id", workspace.id).order("occurred_at", { ascending: false }).limit(20) : null,
  ]);
  if (configs.error) throw new Error(configs.error.message);
  const saved = new Map((configs.data as Config[]).map((c) => [c.channel, c]));
  const list = CHANNEL_CATALOG.map((def) => {
    const account = def.provider ? Boolean(connections.data?.some((c) => c.provider === def.provider && c.status === "connected")) : null;
    return { def, account, config: saved.get(def.key), status: shownStatus(saved.get(def.key)?.status, account) };
  }).filter((c) => (!sp.q || c.def.label.toLowerCase().includes(sp.q.toLowerCase())) && (!sp.estado || c.status === sp.estado));

  return (
    <>
      <PageHeader title="Canais de aquisição" hint="Sem integração autorizada, o canal é registrado à mão. Nada é automatizado por fora.">
        <Link className={ghostCls} href="/marketing">Resultados</Link>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <input name="q" defaultValue={sp.q} placeholder="Canal" aria-label="Buscar canal" className={inputCls + " md:w-64"} />
        <select name="estado" defaultValue={sp.estado ?? ""} aria-label="Estado" className={inputCls + " md:w-48"}>
          <option value="">Todos os estados</option>
          {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      <div className="grid gap-3 md:grid-cols-2">
        {list.map(({ def, account, config, status }) => {
          const link = config?.link_url ?? def.link;
          return (
            <Card key={def.key} title={def.label}>
              <p className="mb-1 text-sm">
                <Badge tone={status === "homologated" ? "good" : status === "not_connected" ? "neutral" : "warn"}>{STATUS_LABEL[status]}</Badge>{" "}
                {account === null ? "Sem integração" : account ? "Conta conectada" : "Conta não conectada"}
                {" · "}Custo mensal: {config && Number(config.monthly_cost_cents) > 0 ? brl(config.monthly_cost_cents) : "não informado"}
              </p>
              <p className="mb-2 text-sm text-stone-600">Entrada: {config?.entry_method ?? def.entry}</p>
              <p className="mb-2 flex flex-wrap gap-3 text-sm">
                <Link className="underline" href={def.href}>Registrar no Radar</Link>
                {link && <a className="underline" href={link} target="_blank" rel="noreferrer">Abrir site oficial</a>}
              </p>
              <details>
                <summary className="cursor-pointer text-sm">Configurar</summary>
                <form action={saveChannel} className="mt-2 grid gap-2">
                  <input type="hidden" name="channel" value={def.key} />
                  <Field label="Estado">
                    <select name="status" defaultValue={status} className={inputCls}>
                      {Object.entries(STATUS_LABEL).filter(([v]) => def.provider || v === "manual" || v === "not_connected")
                        .map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </Field>
                  <Field label="Método de entrada"><input name="method" defaultValue={config?.entry_method ?? def.entry} className={inputCls} /></Field>
                  <Field label="Custo mensal fora da mídia importada (R$)">
                    <input name="cost" inputMode="decimal" className={inputCls}
                      defaultValue={config && Number(config.monthly_cost_cents) > 0 ? (Number(config.monthly_cost_cents) / 100).toFixed(2).replace(".", ",") : ""} />
                  </Field>
                  <Field label="Link oficial"><input name="link" type="url" defaultValue={link ?? ""} className={inputCls} /></Field>
                  <Field label="Observações"><input name="notes" defaultValue={config?.notes ?? ""} className={inputCls} /></Field>
                  <button className={buttonCls}>Salvar</button>
                </form>
              </details>
            </Card>
          );
        })}
      </div>
      {manager && (
        <div className="mt-6 space-y-4">
          <Card title="Registrar interação manual">
            {opportunities?.data?.length ? (
              <form action={addInteraction} className="grid gap-3 md:grid-cols-4 md:items-end">
                <Field label="Oportunidade">
                  <select name="opportunity" className={inputCls}>{opportunities.data.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>
                </Field>
                <Field label="Canal">
                  <select name="channel" className={inputCls}>{CHANNEL_CATALOG.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select>
                </Field>
                <Field label="Nota"><input name="note" className={inputCls} /></Field>
                <button className={buttonCls}>Registrar</button>
              </form>
            ) : <p className="text-sm">Nenhuma oportunidade ainda.</p>}
          </Card>
          <Card title="Últimas interações">
            <form action={syncAttribution} className="mb-2"><button className={ghostCls}>Atualizar a partir do CRM e do site</button></form>
            {touches?.data?.length ? (
              <ul className="space-y-1 text-sm">
                {touches.data.map((t) => <li key={t.id}>{date(t.occurred_at, workspace.timezone)} · {channelDef(t.channel)?.label ?? t.channel}</li>)}
              </ul>
            ) : <p className="text-sm text-stone-600">Nenhuma interação registrada.</p>}
          </Card>
        </div>
      )}
    </>
  );
}
