import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { PAGE_SIZE, pageNumber } from "@/modules/crm/util";
import { decide, generateSuggestions, proposeWeights } from "../actions";

const AREA: Record<string, string> = { icp: "Perfil de cliente", score_weights: "Pesos do score", sources: "Fontes e origens", cadence: "Cadência", other: "Outro" };
const STATUS: Record<string, string> = { proposed: "Proposta", applied: "Aplicada", rejected: "Recusada", reverted: "Revertida" };
type Change = { id: string; area: string; before: unknown; after: unknown; reason: string; proposed_by: string; status: string; created_at: string };

export default async function Page({ searchParams }: { searchParams: Promise<{ p?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const page = pageNumber(params.p), owner = role === "owner";
  const [changes, settings] = await Promise.all([
    supabase.from("strategy_changes").select("id,area,before,after,reason,proposed_by,status,created_at").eq("workspace_id", workspace.id)
      .order("created_at", { ascending: false }).range((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    supabase.from("radar_settings").select("score_weights").eq("workspace_id", workspace.id).maybeSingle(),
  ]);
  if (changes.error) throw new Error(changes.error.message);
  const list = (changes.data as Change[]).slice(0, PAGE_SIZE);
  const button = (id: string, decision: string, text: string) => (
    <form action={decide}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="decision" value={decision} />
      <button className={ghostCls}>{text}</button>
    </form>
  );

  return (
    <>
      <PageHeader title="Mudanças de estratégia" hint="Nada muda sozinho: só o proprietário aplica ou reverte.">
        <div className="flex flex-wrap gap-2">
          <Link className={ghostCls} href="/resultados">Voltar</Link>
          <form action={generateSuggestions}><button className={buttonCls}>Gerar sugestões</button></form>
        </div>
      </PageHeader>
      <Flash params={params} />
      <div className="space-y-3">
        {!list.length && <Empty>Nenhuma sugestão. Elas só surgem com grupos de pelo menos 30 oportunidades.</Empty>}
        {list.map((c) => (
          <Card key={c.id} title={AREA[c.area] ?? c.area}>
            <p className="text-sm"><Badge>{STATUS[c.status]}</Badge> {date(c.created_at)}, por {c.proposed_by}</p>
            <p className="mt-1 text-sm">{c.reason}</p>
            <p className="mt-1 break-words text-xs text-stone-600">Antes: {JSON.stringify(c.before)}. Depois: {JSON.stringify(c.after)}.</p>
            {!["icp", "score_weights"].includes(c.area) && <p className="text-xs text-stone-600">Aplicar apenas registra a decisão; o ajuste é manual.</p>}
            {owner && (
              <div className="mt-2 flex gap-2">
                {c.status === "proposed" && <>{button(c.id, "applied", "Aplicar")}{button(c.id, "rejected", "Recusar")}</>}
                {c.status === "applied" && button(c.id, "reverted", "Reverter")}
              </div>
            )}
          </Card>
        ))}
      </div>
      <Pagination page={page} hasNext={changes.data.length > PAGE_SIZE} base="/resultados/estrategia" />
      {owner && settings.data && (
        <div className="mt-4">
          <Card title="Propor novos pesos do score">
            <form action={proposeWeights} className="flex flex-wrap items-end gap-2">
              {Object.entries(settings.data.score_weights as Record<string, number>).map(([k, v]) => (
                <Field key={k} label={k}><input type="number" name={`w_${k}`} min={0} max={100} defaultValue={v} className={inputCls} /></Field>
              ))}
              <Field label="Motivo"><input name="reason" required className={inputCls} /></Field>
              <button className={ghostCls}>Registrar proposta</button>
            </form>
          </Card>
        </div>
      )}
    </>
  );
}
