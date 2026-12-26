import Link from "next/link";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { CATEGORIES, CATEGORY_KEYS, parseAlerts } from "@/modules/alerts/settings";
import { liveProvider } from "@/modules/cadence/send";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { saveAlerts, saveEmail } from "./actions";

const DAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const { email: e, calendar: c, autoEnroll } = await loadEmailSettings(supabase, workspace.id);
  const live = !!liveProvider();
  const stored = await supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle();
  const a = parseAlerts(stored.data?.channels);
  const hourField = (label: string, name: string, value: number) => (
    <Field label={label}><input className={inputCls} type="number" min={0} max={24} name={name} defaultValue={value} required /></Field>
  );

  return (
    <>
      <PageHeader title="E-mail e expediente" hint="Tudo começa desligado. O prazo de resposta usa o fuso da operação e pula os feriados nacionais.">
        <Link className={ghostCls} href="/cadencias">Cadências</Link>
      </PageHeader>
      <Flash params={sp} />
      <p className="mb-3 text-sm">Envio real: <Badge tone={live ? "good" : "warn"}>{live ? "habilitado no servidor" : "indisponível (tudo é simulado)"}</Badge></p>
      <p className="mb-4 text-sm text-stone-600">Para sair de verdade: conta no provedor (Resend), domínio verificado com SPF, DKIM e DMARC, RESEND_API_KEY, RESEND_WEBHOOK_SECRET,
        ALLOW_LIVE_SEND=true e o webhook apontado para /api/webhooks/email. O provedor proíbe prospecção fria: só saem mensagens a quem procurou a empresa, recebeu proposta ou já comprou.</p>
      <form action={saveEmail} className="space-y-4">
        <Card title="E-mail">
          <div className="grid gap-2 sm:grid-cols-3">
            <Field label="Envio"><select className={inputCls} name="mode" defaultValue={e.mode}>
              <option value="off">Desligado</option><option value="manual">Manual (um clique por mensagem)</option>
              {(role === "owner" || e.mode === "auto") && <option value="auto">Automático (passos de cadência elegíveis)</option>}
            </select></Field>
            <Field label="Nome do remetente"><input className={inputCls} name="from_name" defaultValue={e.fromName} /></Field>
            <Field label="E-mail do remetente (domínio verificado)"><input className={inputCls} type="email" name="from_email" defaultValue={e.fromEmail} /></Field>
            <Field label="Responder para"><input className={inputCls} type="email" name="reply_to" defaultValue={e.replyTo} /></Field>
            <Field label="Limite por dia"><input className={inputCls} type="number" min={0} max={200} name="daily_limit" defaultValue={e.dailyLimit} required /></Field>
            <div className="grid grid-cols-2 gap-2">{hourField("Envia das", "start_hour", e.startHour)}{hourField("até", "end_hour", e.endHour)}</div>
          </div>
          <label className="mt-2 flex gap-2 text-sm"><input type="checkbox" name="inbound" defaultChecked={e.inbound} />
            O endereço de resposta é uma caixa de recebimento do provedor (registra respostas; obrigatório para o envio automático)</label>
          <Field label="Rodapé: razão social e endereço"><textarea className={inputCls} rows={2} name="footer" defaultValue={e.footer} /></Field>
        </Card>
        <Card title="Cadências">
          <label className="flex gap-2 text-sm"><input type="checkbox" name="auto_enroll" defaultChecked={autoEnroll} />
            Inscrever automaticamente quem for elegível (exige o agente de Prospecção com autonomia de execução)</label>
        </Card>
        <Card title="Expediente e prazo de resposta">
          <div className="grid gap-2 sm:grid-cols-3">
            {hourField("Abre", "sla_start", c.startHour)}{hourField("Fecha", "sla_end", c.endHour)}
            <Field label="Prazo da primeira resposta (minutos)"><input className={inputCls} type="number" min={1} name="sla_minutes" defaultValue={c.minutes} required /></Field>
          </div>
          <fieldset className="mt-2 flex flex-wrap gap-3 text-sm"><legend className="mb-1">Dias úteis</legend>
            {DAYS.map((d, i) => <label key={d} className="flex gap-1"><input type="checkbox" name="days" value={i} defaultChecked={c.workDays.includes(i)} />{d}</label>)}
          </fieldset>
          <Field label="Feriados locais e pontos facultativos (AAAA-MM-DD)"><textarea className={inputCls} rows={2} name="holidays" defaultValue={c.holidays.join(" ")} /></Field>
        </Card>
        <button className={buttonCls}>Salvar</button>
      </form>
      {role === "owner" && (
        <form action={saveAlerts} className="mt-4 space-y-2">
          <Card title="Avisos para você por e-mail">
            <p className="mb-2 text-sm text-stone-600">Usa o remetente acima e só sai com o envio real habilitado no servidor. Leva contagens e links, sem dados de clientes.
              A interrupção das automações não silencia estes avisos.</p>
            <label className="flex gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={a.enabled} />Ligar os avisos</label>
            <Field label="Destinatários (até 5)"><textarea className={inputCls} rows={2} name="recipients" defaultValue={a.recipients.join(" ")} /></Field>
            <fieldset className="mt-2 flex flex-wrap gap-3 text-sm"><legend className="mb-1">Avisar sobre</legend>
              {CATEGORY_KEYS.map((k) => <label key={k} className="flex gap-1"><input type="checkbox" name="categories" value={k} defaultChecked={a.categories.includes(k)} />{CATEGORIES[k].label}</label>)}
            </fieldset>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              <Field label="Intervalo mínimo por assunto (minutos)"><input className={inputCls} type="number" min={15} max={1440} name="cooldown" defaultValue={a.cooldownMinutes} required /></Field>
              <Field label="Silêncio a partir das"><input className={inputCls} type="number" min={0} max={23} name="quiet_start" defaultValue={a.quietStart} required /></Field>
              <Field label="até as"><input className={inputCls} type="number" min={0} max={23} name="quiet_end" defaultValue={a.quietEnd} required /></Field>
            </div>
          </Card>
          <button className={buttonCls}>Salvar avisos</button>
        </form>
      )}
    </>
  );
}
