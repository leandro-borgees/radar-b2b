import Link from "next/link";
import { Badge, Card, Empty, Field, Flash, PageHeader, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { flag } from "@/lib/env";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { API_VERSION, getConnection } from "@/modules/whatsapp/meta";
import { checkConnection, disconnect, saveConnection, subscribeWebhook } from "../actions";

const STATUS: Record<string, string> = { connected: "Conectada", error: "Com erro", pending: "Pendente", disabled: "Desconectada", demo: "Demonstração" };

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const sp = await searchParams;
  const { workspace, role } = await requireContext(COMMERCIAL);
  const connection = await getConnection(adminClient(), workspace.id);
  const owner = role === "owner";
  return (
    <>
      <PageHeader title="Conexão do WhatsApp" hint="Cloud API desta operação"><Link className={ghostCls} href="/whatsapp">Voltar</Link></PageHeader>
      <Flash params={sp} />
      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Situação">
          {!connection ? <Empty>Nenhum número conectado. O atendimento funciona pelo botão de abrir o WhatsApp e registro manual.</Empty> : (
            <div className="space-y-2 text-sm">
              <p><Badge tone={connection.status === "connected" ? "good" : "warn"}>{STATUS[connection.status]}</Badge> {connection.display_name}</p>
              <p>ID do número: {connection.external_account_id} · Conta: {connection.config.waba_id ?? "—"}</p>
              <p>Versão da API: {connection.api_version ?? "—"} · Verificada em {date(connection.last_checked_at, workspace.timezone)}</p>
              {connection.last_error && <p className="text-red-900">{connection.last_error}</p>}
              {owner && (
                <form className="flex flex-wrap gap-2">
                  <button className={ghostCls} formAction={checkConnection}>Verificar saúde</button>
                  <button className={ghostCls} formAction={subscribeWebhook}>Inscrever webhooks</button>
                  <button className={ghostCls} formAction={disconnect}>Desconectar</button>
                </form>
              )}
            </div>
          )}
          <p className="mt-3 text-sm">Envio real: <Badge tone={flag("ALLOW_LIVE_SEND") ? "good" : "warn"}>{flag("ALLOW_LIVE_SEND") ? "habilitado" : "desligado (tudo é simulado)"}</Badge></p>
          <p className="text-sm text-stone-600">Webhook: /api/webhooks/whatsapp. Segredos do app e token de verificação ficam no servidor.</p>
        </Card>
        {owner ? (
          <Card title="Conectar número">
            <p className="mb-3 text-sm text-stone-600">
              Use um token de sistema com as permissões whatsapp_business_management e whatsapp_business_messaging ({API_VERSION}).
              O cadastro incorporado (Embedded Signup) ainda não está disponível.
            </p>
            <form action={saveConnection} className="space-y-2">
              <Field label="Nome para exibição"><input name="name" className={inputCls} /></Field>
              <Field label="ID do número (phone_number_id)"><input name="phoneNumberId" required inputMode="numeric" className={inputCls} /></Field>
              <Field label="ID da conta WhatsApp Business"><input name="wabaId" required inputMode="numeric" className={inputCls} /></Field>
              <Field label="Token de acesso (armazenado cifrado)"><input name="token" type="password" required autoComplete="off" className={inputCls} /></Field>
              <button className={buttonCls}>Verificar e salvar</button>
            </form>
          </Card>
        ) : <Card>Somente o proprietário altera a conexão.</Card>}
      </div>
    </>
  );
}
