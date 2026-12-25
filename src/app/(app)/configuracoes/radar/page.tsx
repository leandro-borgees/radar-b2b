import Link from "next/link";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { DEFAULT_WEIGHTS, WEIGHT_KEYS, WEIGHT_LABEL, type Weights } from "@/modules/assistant/rules";
import { saveRadar } from "./actions";

type Settings = {
  goals: string | null; icp: string | null; icp_confirmed_at: string | null; segments: string[]; regions: string[];
  priority_zones: string[]; target_ticket_cents: number | null; target_margin_bps: number | null;
  monthly_media_budget_cents: number; ai_monthly_token_limit: number | null; daily_capacity: number; score_weights: Weights;
};
const reais = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2).replace(".", ","));

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { data, error } = await supabase.from("radar_settings")
    .select("goals,icp,icp_confirmed_at,segments,regions,priority_zones,target_ticket_cents,target_margin_bps,monthly_media_budget_cents,ai_monthly_token_limit,daily_capacity,score_weights")
    .eq("workspace_id", workspace.id).maybeSingle();
  if (error) throw new Error(error.message);
  const s = data as Settings | null;
  const weights = { ...DEFAULT_WEIGHTS, ...s?.score_weights };

  return (
    <>
      <PageHeader title="Configurações do Radar" hint="Objetivos, perfil ideal, limites e pontuação usados pelos agentes">
        <Link className={ghostCls} href="/comando">Central de comando</Link>
      </PageHeader>
      <Flash params={params} />
      <form action={saveRadar} className="space-y-4">
        <Card title="Objetivos e perfil ideal">
          <div className="space-y-3">
            <Field label="Objetivos comerciais"><textarea className={inputCls} name="goals" rows={3} maxLength={2000} defaultValue={s?.goals ?? ""} /></Field>
            <Field label="Perfil de cliente ideal (ICP)"><textarea className={inputCls} name="icp" rows={3} maxLength={2000} defaultValue={s?.icp ?? ""} /></Field>
            <p className="text-sm">
              {s?.icp_confirmed_at
                ? <Badge tone="good">Perfil confirmado em {date(s.icp_confirmed_at, workspace.timezone)}</Badge>
                : <Badge tone="warn">Perfil não confirmado</Badge>}
            </p>
          </div>
        </Card>
        <Card title="Mercado">
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Segmentos (um por linha ou vírgula)"><textarea className={inputCls} name="segments" rows={4} defaultValue={s?.segments.join("\n")} /></Field>
            <Field label="Regiões"><textarea className={inputCls} name="regions" rows={4} defaultValue={s?.regions.join("\n")} /></Field>
            <Field label="Zonas prioritárias"><textarea className={inputCls} name="zones" rows={4} defaultValue={s?.priority_zones.join("\n")} /></Field>
          </div>
        </Card>
        <Card title="Metas e limites">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Ticket desejado (R$)"><input className={inputCls} name="ticket" inputMode="decimal" defaultValue={reais(s?.target_ticket_cents)} /></Field>
            <Field label="Margem desejada (%)"><input className={inputCls} name="margin" inputMode="decimal" defaultValue={s?.target_margin_bps == null ? "" : String(s.target_margin_bps / 100).replace(".", ",")} /></Field>
            <Field label="Verba de mídia autorizada por mês (R$)"><input className={inputCls} name="budget" inputMode="decimal" defaultValue={reais(s?.monthly_media_budget_cents ?? 0)} /></Field>
            <Field label="Limite mensal de tokens de IA"><input className={inputCls} name="ai_limit" inputMode="numeric" defaultValue={s?.ai_monthly_token_limit ?? ""} /></Field>
            <Field label="Capacidade diária de abordagens"><input className={inputCls} type="number" name="capacity" min={1} max={1000} required defaultValue={s?.daily_capacity ?? 20} /></Field>
          </div>
          <p className="mt-2 text-sm text-stone-600">O limite de tokens só pode reduzir o limite do servidor. Vazio usa o do servidor. A verba é um teto informado, não dispara gasto.</p>
        </Card>
        <Card title="Pesos da pontuação (somam 100)">
          <div className="grid gap-3 sm:grid-cols-3">
            {WEIGHT_KEYS.map((k) => (
              <Field key={k} label={WEIGHT_LABEL[k]}>
                <input className={inputCls} type="number" name={`w_${k}`} min={0} max={100} required defaultValue={weights[k]} />
              </Field>
            ))}
          </div>
        </Card>
        <div className="flex flex-wrap gap-2">
          <button className={buttonCls} name="intent" value="save">Salvar</button>
          <button className={ghostCls} name="intent" value="confirm">Salvar e confirmar ICP</button>
        </div>
      </form>
    </>
  );
}
