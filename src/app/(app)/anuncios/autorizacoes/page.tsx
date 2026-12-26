import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { flag } from "@/lib/env";
import { brl, date } from "@/lib/format";
import { ACTIONS, monthlyCapCents, type Action } from "@/modules/ads/executor";
import { checkChange, createAuthorization, executeChange, requestChange, revokeAuthorization, undoBudget } from "./actions";

const APPROVAL: Record<string, string> = { pending: "Aguardando aprovação", approved: "Aprovado", rejected: "Recusado", used: "Usado", revoked: "Substituído", expired: "Expirado" };

export default async function Page({ searchParams }: { searchParams: Promise<{ todas?: string; ok?: string; erro?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const [auths, connections, campaigns, approvals, pending, applied] = await Promise.all([
    supabase.from("ad_authorizations").select("id,connection_id,campaign_id,actions,max_daily_budget_cents,max_changes_per_day,expires_at,revoked_at")
      .eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(100),
    supabase.from("connections").select("id,display_name").eq("workspace_id", workspace.id).in("provider", ["google_ads", "instagram_ads"]),
    supabase.from("campaigns").select("id,name,connection_id,external_id,daily_budget_cents").eq("workspace_id", workspace.id),
    supabase.from("approvals").select("id,title,status,amount_cents,expires_at").eq("workspace_id", workspace.id)
      .eq("action_kind", "ads.change").order("created_at", { ascending: false }).limit(20),
    supabase.from("ad_budget_reservations").select("id,connection_id,campaign_id,action,status,new_daily_budget_cents,attempted_at")
      .eq("workspace_id", workspace.id).in("status", ["reserved", "uncertain"]).order("created_at").limit(50),
    supabase.from("ad_budget_reservations").select("id,connection_id,campaign_id,new_daily_budget_cents,previous_daily_budget_cents,attempted_at")
      .eq("workspace_id", workspace.id).eq("action", "set_budget").eq("status", "applied")
      .order("attempted_at", { ascending: false }).limit(100),
  ]);
  if (auths.error) throw new Error(auths.error.message);
  const now = new Date().toISOString();
  const live = auths.data.filter((a) => !a.revoked_at && Date.parse(a.expires_at) > Date.parse(now));
  const shown = sp.todas ? auths.data : live;
  const account = (id: string) => connections.data?.find((c) => c.id === id)?.display_name ?? "conta removida";
  const published = campaigns.data?.filter((c) => c.external_id) ?? [];
  // Só a última mudança de cada campanha, e só enquanto a verba continuar a que ela deixou.
  const undoable = (applied.data ?? []).filter((r, i, all) => all.findIndex((x) => x.campaign_id === r.campaign_id) === i
    && Number(r.previous_daily_budget_cents) > 0 && Number(r.previous_daily_budget_cents) !== Number(r.new_daily_budget_cents)
    && Number(campaigns.data?.find((c) => c.id === r.campaign_id)?.daily_budget_cents) === Number(r.new_daily_budget_cents));

  return (
    <>
      <PageHeader title="Autorizações de mídia" hint="Limites de verba, frequência, conta, campanha e prazo para mudanças em campanhas publicadas.">
        <Link className={ghostCls} href="/anuncios">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      {!flag("ALLOW_LIVE_ADS") && (
        <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          A publicação real está desligada (ALLOW_LIVE_ADS): nada é lido nem alterado na plataforma.
        </p>
      )}
      <p className="mb-2 text-sm text-stone-600">
        O limite de &quot;Todas da conta&quot; soma só as campanhas registradas no Radar; as criadas direto no gerenciador não entram.
      </p>
      <p className="mb-2 text-sm">
        <Link className="underline" href={sp.todas ? "/anuncios/autorizacoes" : "/anuncios/autorizacoes?todas=1"}>
          {sp.todas ? "Mostrar só as vigentes" : "Mostrar também revogadas e expiradas"}
        </Link>
      </p>
      {shown.length ? (
        <Table head={["Conta", "Campanha", "Ações", "Limite diário", "Teto mensal", "Mudanças/dia", "Expira", ""]}>
          {shown.map((a) => (
            <tr key={a.id}>
              <td>{account(a.connection_id)}</td>
              <td>{campaigns.data?.find((c) => c.id === a.campaign_id)?.name ?? "Todas (limite vale para a soma da conta)"}</td>
              <td>{(a.actions as Action[]).filter((x) => x in ACTIONS).map((x) => ACTIONS[x]).join(", ")}</td>
              <td>{brl(a.max_daily_budget_cents)}</td>
              <td>{monthlyCapCents(a.actions) === null ? "sem teto" : brl(monthlyCapCents(a.actions)!)}</td>
              <td>{a.max_changes_per_day}</td>
              <td>{date(a.expires_at, workspace.timezone)}</td>
              <td>
                {a.revoked_at ? <Badge tone="bad">Revogada</Badge> : role === "owner" && (
                  <form action={revokeAuthorization}><input type="hidden" name="id" value={a.id} /><button className={ghostCls}>Revogar</button></form>
                )}
              </td>
            </tr>
          ))}
        </Table>
      ) : <Empty>Nenhuma autorização.</Empty>}

      <div className="mt-6 space-y-4">
        {!!pending.data?.length && (
          <Card title="Mudanças sem resultado confirmado">
            <p className="mb-2 text-sm text-stone-600">
              Enquanto não houver confirmação, a conta não aceita outra mudança. Conferir apenas lê a plataforma; nada é reenviado.
            </p>
            <ul className="space-y-2 text-sm">
              {pending.data.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2">
                  <span>
                    {account(r.connection_id)} · {campaigns.data?.find((c) => c.id === r.campaign_id)?.name ?? "campanha removida"} · {ACTIONS[r.action as Action]}
                    {r.new_daily_budget_cents !== null ? ` para ${brl(Number(r.new_daily_budget_cents))}` : ""}
                    {r.attempted_at ? ` · enviada em ${date(r.attempted_at, workspace.timezone)}` : ""}
                  </span>
                  <Badge tone="warn">{r.status === "uncertain" ? "Sem confirmação" : "Em andamento"}</Badge>
                  {role === "owner" && r.status === "uncertain" && flag("ALLOW_LIVE_ADS") && (
                    <form action={checkChange}><input type="hidden" name="id" value={r.id} /><button className={ghostCls}>Conferir agora</button></form>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
        {(role === "owner" || role === "media") && !!undoable.length && (
          <Card title="Desfazer mudança de verba">
            <p className="mb-2 text-sm text-stone-600">Volta à verba anterior com a mesma aprovação e os mesmos limites; nada é enviado sem aprovar.</p>
            <ul className="space-y-2 text-sm">
              {undoable.map((r) => {
                const usable = live.filter((a) => a.connection_id === r.connection_id && (!a.campaign_id || a.campaign_id === r.campaign_id)
                  && (a.actions as string[]).includes("set_budget"));
                return (
                  <li key={r.id} className="flex flex-wrap items-center gap-2">
                    <span>
                      {campaigns.data?.find((c) => c.id === r.campaign_id)?.name ?? "campanha removida"}: de {brl(Number(r.new_daily_budget_cents))} de volta para {brl(Number(r.previous_daily_budget_cents))}
                    </span>
                    {usable.length ? (
                      <form action={undoBudget} className="flex flex-wrap gap-2">
                        <input type="hidden" name="reservation" value={r.id} />
                        <select name="authorization" aria-label="Autorização" className={inputCls + " md:w-64"}>
                          {usable.map((a) => <option key={a.id} value={a.id}>{account(a.connection_id)} · até {brl(a.max_daily_budget_cents)} por dia</option>)}
                        </select>
                        <button className={ghostCls}>Pedir para desfazer</button>
                      </form>
                    ) : <Badge>sem autorização vigente para verba</Badge>}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
        {role === "owner" && (
          <Card title="Nova autorização">
            {connections.data?.length ? (
              <form action={createAuthorization} className="grid gap-3 md:grid-cols-3 md:items-end">
                <Field label="Conta"><select name="connection" className={inputCls}>{connections.data.map((c) => <option key={c.id} value={c.id}>{c.display_name}</option>)}</select></Field>
                <Field label="Campanha">
                  <select name="campaign" className={inputCls}>
                    <option value="">Todas da conta</option>
                    {campaigns.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </Field>
                <fieldset className="text-sm">
                  <legend>Ações</legend>
                  {Object.entries(ACTIONS).map(([v, l]) => <label key={v} className="mr-3 inline-flex min-h-8 items-center gap-1 whitespace-nowrap"><input type="checkbox" name="actions" value={v} /> {l}</label>)}
                </fieldset>
                <Field label="Limite de verba diária (R$)"><input name="max" required inputMode="decimal" className={inputCls} /></Field>
                <Field label="Teto mensal (R$, opcional)"><input name="month_max" inputMode="decimal" className={inputCls} /></Field>
                <Field label="Mudanças por dia"><input name="per_day" type="number" min={1} max={50} defaultValue={1} className={inputCls} /></Field>
                <Field label="Expira em"><input name="expires" type="datetime-local" required className={inputCls} /></Field>
                <button className={buttonCls}>Autorizar</button>
              </form>
            ) : <p className="text-sm">Cadastre uma conta de anúncios primeiro.</p>}
          </Card>
        )}
        {(role === "owner" || role === "media") && (
          <Card title="Preparar mudança">
            {live.length && published.length ? (
              <form action={requestChange} className="grid gap-3 md:grid-cols-4 md:items-end">
                <Field label="Autorização">
                  <select name="authorization" className={inputCls}>
                    {live.map((a) => <option key={a.id} value={a.id}>{account(a.connection_id)} até {brl(a.max_daily_budget_cents)}</option>)}
                  </select>
                </Field>
                <Field label="Campanha"><select name="campaign" className={inputCls}>{published.map((c) => <option key={c.id} value={c.id}>{c.name} ({brl(c.daily_budget_cents)})</option>)}</select></Field>
                <Field label="Ação"><select name="action" className={inputCls}>{Object.entries(ACTIONS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
                <Field label="Nova verba diária (R$)"><input name="budget" inputMode="decimal" className={inputCls} /></Field>
                <button className={buttonCls}>Pedir aprovação</button>
              </form>
            ) : <p className="text-sm text-stone-600">É preciso ter uma autorização vigente e uma campanha publicada.</p>}
          </Card>
        )}
        <Card title="Pedidos">
          {approvals.data?.length ? (
            <ul className="space-y-2 text-sm">
              {approvals.data.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2">
                  <span>{a.title}{a.amount_cents ? `: ${brl(a.amount_cents)}` : ""}</span>
                  <Badge tone={a.status === "approved" ? "good" : "neutral"}>{APPROVAL[a.status] ?? a.status}</Badge>
                  {role === "owner" && a.status === "approved" && (
                    <form action={executeChange}><input type="hidden" name="approval" value={a.id} /><button className={ghostCls}>Revalidar e executar</button></form>
                  )}
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-stone-600">Nenhum pedido. A decisão é tomada na tela de aprovações.</p>}
        </Card>
      </div>
    </>
  );
}
