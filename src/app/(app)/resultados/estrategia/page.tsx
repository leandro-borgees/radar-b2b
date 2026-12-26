import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { PAGE_SIZE, pageNumber } from "@/modules/crm/util";
import { CRITERION_LABEL, type Criterion } from "@/modules/scoring/score";
import { simulateWeights, versions, type ChangeRow } from "@/modules/learning/suggestions";
import { decide, generateSuggestions, proposeWeights, restore } from "../actions";
import { pct } from "../view";

const AREA: Record<string, string> = { icp: "Perfil de cliente", score_weights: "Pesos do score", sources: "Fontes e origens", cadence: "Cadência", other: "Outro" };
const STATUS: Record<string, string> = { proposed: "Proposta", applied: "Aplicada", rejected: "Recusada", reverted: "Revertida" };
type Change = { id: string; area: string; before: unknown; after: unknown; reason: string; proposed_by: string; status: string; created_at: string };

const criterion = (k: string) => CRITERION_LABEL[k as Criterion] ?? k;
/** Antes/depois legível: pesos com os nomes dos critérios, textos versionados pela própria tela deles. */
function describe(value: unknown) {
  const v = (value ?? {}) as { score_weights?: Record<string, number>; segments?: string[]; text_key?: string };
  if (v.text_key) return v.text_key.startsWith("cadence:") ? "passos da cadência (ver Textos)" : "orientação de prompt (ver Textos)";
  if (v.score_weights) return Object.entries(v.score_weights).map(([k, n]) => `${criterion(k)} ${n}`).join(", ");
  if (v.segments) return `segmentos: ${v.segments.join(", ") || "nenhum"}`;
  return JSON.stringify(value);
}

function Preview({ data }: { data: Awaited<ReturnType<typeof simulateWeights>> }) {
  const rate = (r: (typeof data.classes)[number]["currentRate"]) => (r.insufficient || !r.interval
    ? `amostra insuficiente (${r.n})` : `${pct(r.interval[0])} a ${pct(r.interval[1])} (${r.n})`);
  return (
    <div className="mt-2 text-xs">
      <p><Badge tone="warn">simulação offline</Badge> {data.sample} oportunidades pontuadas, {data.changed} mudariam de classe
        {data.ignored > 0 && `, ${data.ignored} fora por falta de dados`}. Não é previsão de ganho.</p>
      <ul>{data.classes.map((c) => (
        <li key={c.class}>Classe {c.class}: {c.current} para {c.proposed}. Ganho nas decididas: hoje {rate(c.currentRate)}, proposto {rate(c.proposedRate)}.</li>
      ))}</ul>
    </div>
  );
}

export default async function Page({ searchParams }: { searchParams: Promise<{ p?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const page = pageNumber(params.p), owner = role === "owner";
  const [changes, settings, trail] = await Promise.all([
    supabase.from("strategy_changes").select("id,area,before,after,reason,proposed_by,status,created_at").eq("workspace_id", workspace.id)
      .order("created_at", { ascending: false }).range((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    supabase.from("radar_settings").select("score_weights,segments").eq("workspace_id", workspace.id).maybeSingle(),
    supabase.from("strategy_changes").select("id,area,before,after,status,created_at").eq("workspace_id", workspace.id)
      .in("area", ["icp", "score_weights"]).order("created_at", { ascending: false }).limit(200),
  ]);
  if (changes.error) throw new Error(changes.error.message);
  const list = (changes.data as Change[]).slice(0, PAGE_SIZE);
  if (trail.error) throw new Error(trail.error.message);
  const history = versions(trail.data as ChangeRow[], (settings.data ?? {}) as Record<string, unknown>);
  // Simulação offline só para os rascunhos de pesos desta página (no máximo três).
  const drafts = list.filter((c) => c.area === "score_weights" && c.status === "proposed"
    && (c.after as { score_weights?: unknown } | null)?.score_weights).slice(0, 3);
  const previews = new Map(await Promise.all(drafts.map(async (c) =>
    [c.id, await simulateWeights(supabase, workspace.id, (c.after as { score_weights: Record<string, unknown> }).score_weights)] as const)));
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
          <Link className={ghostCls} href="/resultados/estrategia/textos">Textos e cadências</Link>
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
            <p className="mt-1 break-words text-xs text-stone-600">Antes: {describe(c.before)}. Depois: {describe(c.after)}.</p>
            {previews.has(c.id) && <Preview data={previews.get(c.id)!} />}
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
      {history.length > 0 && (
        <div className="mt-4">
          <Card title="Versões de perfil de cliente e pesos">
            <ul className="space-y-2 text-sm">
              {history.slice(0, 20).map((v) => (
                <li key={v.id} className="flex flex-wrap items-center gap-2">
                  <span>{AREA[v.area]} v{v.number}</span><Badge>{v.state}</Badge><span>{date(v.created_at)}</span>
                  <span className="break-words text-xs text-stone-600">{describe(v.after)}</span>
                  {owner && (v.state === "substituída" || v.state === "revertida") && (
                    <form action={restore}><input type="hidden" name="id" value={v.id} /><button className={ghostCls}>Restaurar</button></form>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
      {owner && settings.data && (
        <div className="mt-4">
          <Card title="Propor novos pesos do score">
            <form action={proposeWeights} className="flex flex-wrap items-end gap-2">
              {Object.entries(settings.data.score_weights as Record<string, number>).map(([k, v]) => (
                <Field key={k} label={criterion(k)}><input type="number" name={`w_${k}`} min={0} max={100} defaultValue={v} className={inputCls} /></Field>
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
