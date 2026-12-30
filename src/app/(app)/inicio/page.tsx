import Link from "next/link";
import { Badge, buttonCls, Card, ghostCls, NextStepBanner, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { loadReport, parsePeriod } from "@/modules/reports/data";
import { money, percent, Stat } from "../relatorios/view";
import { FirstSteps } from "./first-steps";

export default async function Page() {
  const { supabase, workspace, role } = await requireContext();
  const r = await loadReport(supabase, workspace.id, role, parsePeriod({}, workspace.timezone), workspace.timezone);
  const spend = r.spendByChannel.reduce((t, s) => t + s.costCents, 0);
  return (
    <>
      <PageHeader title="Visão geral" hint={`${workspace.name}: mês atual`}>
        {["owner", "commercial_manager", "finance", "media"].includes(role) && <Link className={ghostCls} href="/relatorios">Ver relatórios</Link>}
      </PageHeader>
      {(role === "owner" || role === "commercial_manager") && <FirstSteps supabase={supabase} workspace={workspace} />}
      {r.demo && <p className="mb-3"><Badge tone="warn">Inclui dados de demonstração</Badge></p>}
      {r.can.pipeline && (
        <div className="mb-4"><NextStepBanner action={<Link className={buttonCls} href="/hoje">Ver central comercial</Link>}>
          <p className="text-sm font-medium">
            {r.result.orders > 0
              ? `${r.result.orders} pedido(s) ganhos neste mês, com ${r.proposals.count} proposta(s) ainda aberta(s).`
              : r.proposals.count > 0
                ? `Nenhum pedido ganho ainda neste mês, mas há ${r.proposals.count} proposta(s) aberta(s) para acompanhar.`
                : "Nenhum pedido ganho e nenhuma proposta aberta neste mês."}
          </p>
          <p className="mt-1 text-sm text-gelo/80">Próximo passo: priorizar os itens pendentes de hoje.</p>
        </NextStepBanner></div>
      )}
      {!r.can.pipeline && !r.can.media ? <Card>Use o menu para acompanhar a operação.</Card> : (
        <div className="grid gap-3 md:grid-cols-3">
          {r.can.media && <Stat label="Investimento em mídia" value={money(spend)} />}
          {r.can.pipeline && <>
            <Stat label="Pedidos ganhos" value={r.result.orders} />
            <Stat label="Taxa de qualificação" value={percent(r.qualificationRate)} hint={`${r.entered} oportunidades novas`} />
            <Stat label="Propostas abertas (previsão)" value={r.proposals.count} hint={`${money(r.proposals.cents)}: não é receita`} />
          </>}
          {r.response && <Stat label="Tempo mediano de 1ª resposta"
            value={r.response.medianMinutes === null ? "—" : `${Math.round(r.response.medianMinutes)} min`}
            hint={`${r.response.unanswered} conversas sem resposta`} />}
          {r.can.finance && <>
            <Stat label="Valor fechado" value={money(r.result.closedCents)} />
            <Stat label="Recebido" value={money(r.receivedCents)} hint="Caixa do período" />
          </>}
        </div>
      )}
    </>
  );
}
