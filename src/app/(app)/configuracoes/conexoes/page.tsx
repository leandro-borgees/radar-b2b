import Link from "next/link";
import { Badge, Empty, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { Back } from "../back";

const PROVIDER: Record<string, string> = { google_ads: "Google Ads", instagram_ads: "Instagram Ads", whatsapp: "WhatsApp", google_gmail: "Gmail", google_drive: "Google Drive", google_calendar: "Google Agenda", google_gmail_write: "Rascunhos no Gmail", google_calendar_write: "Eventos na Google Agenda", google_business: "Perfil da Empresa no Google", meta_social: "Facebook e Instagram (publicação)" };
const STATUS: Record<string, string> = { pending: "Pendente", connected: "Conectada", error: "Com erro", disabled: "Desativada", demo: "Demonstração" };

export default async function Page() {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { data, error } = await supabase.from("connections").select("id,provider,display_name,status,last_checked_at,last_error")
    .eq("workspace_id", workspace.id).order("provider");
  return (
    <>
      <PageHeader title="Conexões" hint="Contas conectadas"><Back /></PageHeader>
      <p className="mb-4"><Link className="font-medium underline" href="/configuracoes/conexoes/google">Gmail, Drive, Agenda e Perfil da Empresa</Link></p>
      <p className="mb-4"><Link className="font-medium underline" href="/configuracoes/conexoes/social">Facebook e Instagram (publicação)</Link></p>
      {error ? <Empty>Não foi possível carregar as conexões.</Empty> : !data.length ? <Empty>Nenhuma conexão configurada.</Empty> : (
        <Table head={["Serviço", "Conta", "Situação", "Última verificação"]}>
          {data.map((c) => (
            <tr key={c.id}><td>{PROVIDER[c.provider] ?? c.provider}</td><td>{c.display_name}</td>
              <td><Badge tone={c.status === "connected" ? "good" : c.status === "error" ? "bad" : "warn"}>{STATUS[c.status] ?? c.status}</Badge>
                {c.last_error && <p className="text-xs text-red-900">{c.last_error}</p>}</td>
              <td>{date(c.last_checked_at, workspace.timezone)}</td></tr>
          ))}
        </Table>
      )}
    </>
  );
}
