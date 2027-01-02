import { Badge, Card, Empty, Flash, ghostCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { ALERT_KIND, queueHealth, readHealth } from "@/modules/health/service";
import { emergencyState } from "@/modules/maintenance/emergency";
import { heldCount } from "@/modules/maintenance/resume";
import { Back } from "../back";
import { resolveAlert } from "./actions";
import { EmergencyCard } from "./emergency-card";

const STATUS = { ok: ["good", "Funcionando"], degraded: ["warn", "Com problemas"], down: ["bad", "Parado"] } as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const owner = role === "owner";
  const params = await searchParams;
  // A fila não é legível pelo usuário: contagens pelo servidor, só desta operação.
  const db = adminClient(), now = new Date();
  const [system, mine, alerts, emergency] = await Promise.all([
    readHealth(db, now), queueHealth(db, now, workspace.id),
    supabase.from("tasks").select("id,title,created_at").eq("workspace_id", workspace.id).eq("kind", ALERT_KIND)
      .is("done_at", null).order("created_at", { ascending: false }).limit(20),
    owner ? emergencyState(supabase, workspace.id) : null,
  ]);
  const held = owner && emergency?.available ? await heldCount(db, workspace.id) : 0;
  const [tone, text] = STATUS[system.status];
  return (
    <>
      <PageHeader title="Saúde do sistema" hint="Processamento automático, fila em segundo plano e alertas internos."><Back /></PageHeader>
      <Flash params={params} />
      <div className="space-y-4">
        <Card title="Processamento automático">
          <p className="text-sm"><Badge tone={tone}>{text}</Badge>{" "}
            {system.heartbeatSeconds === null ? "Nenhum sinal do processamento automático registrado."
              : `Último sinal do processamento automático há ${Math.round(system.heartbeatSeconds / 60)} min.`}</p>
        </Card>
        <Card title="Fila desta operação">
          <ul className="text-sm">
            <li>Aguardando execução: {mine.backlog}</li>
            <li>Mais antiga aguardando há: {Math.round(mine.oldestPendingSeconds / 60)} min</li>
            <li>Falhas nas últimas 24 h: {mine.failed24h}</li>
            <li>Presas há mais de 10 min (retomadas automaticamente): {mine.stuck}</li>
          </ul>
        </Card>
        <Card title="Alertas abertos">
          {!alerts.data?.length ? <Empty>Nenhum alerta aberto.</Empty> : (
            <ul className="space-y-2 text-sm">{alerts.data.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>{a.title} <span className="text-muted">({date(a.created_at, workspace.timezone)})</span></span>
                <form action={resolveAlert}><input type="hidden" name="id" value={a.id} /><button className={ghostCls}>Marcar como visto</button></form>
              </li>
            ))}</ul>
          )}
        </Card>
        {owner && emergency && <EmergencyCard state={emergency} held={held} />}
      </div>
    </>
  );
}
