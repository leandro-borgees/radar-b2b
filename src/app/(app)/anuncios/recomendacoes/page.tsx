import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { LIMITS } from "@/modules/ads/recommend";
import { requestChange } from "../autorizacoes/actions";
import { analyzeAudience, importTerms, runAnalysis, setStatus } from "./actions";

const SIZE = 20;
const STATUS: Record<string, string> = { open: "Aberta", accepted: "Aceita", dismissed: "Descartada", applied: "Aplicada" };
const RISK: Record<string, string> = { low: "baixo", medium: "médio", high: "alto" };
const CONFIDENCE: Record<string, string> = { insufficient: "amostra insuficiente", low: "baixa", medium: "média", high: "alta" };
const KIND: Record<string, string> = {
  negative_term: "Termo para negativar", waste: "Desperdício", creative: "Criativo", landing_page: "Página de destino",
  tracking: "Rastreamento", sample: "Amostra", ctr: "Poucos cliques", qualification: "Qualificação",
  delay: "Demora comercial", closing: "Fechamento", margin: "Margem",
  keyword: "Nova palavra-chave", pause: "Pausa", audience: "Público", budget: "Verba", bid: "Lance", copy: "Texto do anúncio", ab_test: "Teste A/B",
};

export default async function Page({ searchParams }: {
  searchParams: Promise<{ situacao?: string; tipo?: string; p?: string; ok?: string; erro?: string }>;
}) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const editor = role === "owner" || role === "media";
  const page = Math.max(1, Number(sp.p) || 1);
  const status = sp.situacao ?? "open";
  let query = supabase.from("ad_recommendations").select("id,campaign_id,kind,title,evidence,window_days,sample_size,risk,confidence,status,created_at")
    .eq("workspace_id", workspace.id).order("created_at", { ascending: false }).order("id").range((page - 1) * SIZE, page * SIZE);
  if (status !== "todas") query = query.eq("status", status);
  if (sp.tipo) query = query.eq("kind", sp.tipo);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const [auths, meta] = await Promise.all([
    supabase.from("ad_authorizations").select("id,campaign_id,connection_id,actions,expires_at,revoked_at")
      .eq("workspace_id", workspace.id).is("revoked_at", null).gt("expires_at", new Date().toISOString()).limit(100),
    supabase.from("connections").select("id,display_name").eq("workspace_id", workspace.id)
      .eq("provider", "instagram_ads").eq("status", "connected"),
  ]);
  const campaigns = await supabase.from("campaigns").select("id,connection_id").eq("workspace_id", workspace.id);
  const pauseAuths = (campaign: string) => (auths.data ?? []).filter((a) => (a.actions as string[]).includes("pause")
    && a.connection_id === campaigns.data?.find((c) => c.id === campaign)?.connection_id && (!a.campaign_id || a.campaign_id === campaign));
  const base = `/anuncios/recomendacoes?${new URLSearchParams({ situacao: status, tipo: sp.tipo ?? "" })}`;

  return (
    <>
      <PageHeader title="Recomendações de mídia" hint={`Regras fixas sobre os últimos ${LIMITS.windowDays} dias. Nada muda sozinho na plataforma.`}>
        <Link className={ghostCls} href="/anuncios">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <p className="mb-3 text-sm text-stone-600">
        Mínimos: {LIMITS.termClicks} cliques por termo, {LIMITS.pageClicks} cliques por campanha, {LIMITS.creativeImpressions} impressões por anúncio.
      </p>
      <p className="mb-3 text-sm text-stone-600">
        Aceitar não muda nada na plataforma: verba vai por <Link className="underline" href="/anuncios/autorizacoes">Autorizações</Link>;
        texto, palavra, lance e público, em um rascunho novo ou no gerenciador. Público só é sugerido pela consulta por idade na Meta
        (cliques não são pedidos); no Google e por região ainda falta dado.
        Sem métricas reais com o mínimo abaixo, nenhuma proposta é feita.
      </p>
      {editor && <form action={runAnalysis} className="mb-4"><button className={buttonCls}>Analisar agora</button></form>}
      {editor && (meta.data?.length ? (
        <form action={analyzeAudience} className="mb-4 flex flex-wrap gap-2">
          <select name="connection" aria-label="Conta Meta" className={inputCls + " md:w-64"}>
            {meta.data.map((c) => <option key={c.id} value={c.id}>{c.display_name}</option>)}
          </select>
          <button className={ghostCls}>Consultar público por idade</button>
        </form>
      ) : <p className="mb-4 text-sm text-stone-600">Público por idade: nenhuma conta Meta conectada (não configurado).</p>)}
      <form className="mb-4 flex flex-wrap gap-2">
        <select name="situacao" defaultValue={status} aria-label="Situação" className={inputCls + " md:w-44"}>
          <option value="todas">Todas</option>
          {Object.entries(STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select name="tipo" defaultValue={sp.tipo ?? ""} aria-label="Tipo" className={inputCls + " md:w-52"}>
          <option value="">Todos os tipos</option>
          {Object.entries(KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {data.length ? (
        <div className="space-y-3">
          {data.slice(0, SIZE).map((r) => {
            // Evidência antiga pode ser um texto solto, não um objeto.
            const evidence: Record<string, unknown> = r.evidence && typeof r.evidence === "object" ? r.evidence : { detalhe: r.evidence };
            return (
            <Card key={r.id} title={KIND[r.kind] ?? r.kind}>
              <p className="text-sm">{r.title}</p>
              <p className="mt-1 text-sm text-stone-600">
                <Badge tone={r.confidence === "insufficient" ? "neutral" : "warn"}>confiança: {CONFIDENCE[r.confidence]}</Badge>{" "}
                risco {RISK[r.risk]} · janela de {r.window_days} dias · amostra {r.sample_size} · {STATUS[r.status]} · {date(r.created_at, workspace.timezone)}
              </p>
              {"depois" in evidence && (
                <p className="mt-1 text-sm">
                  Antes: {String(evidence.antes)}<br />
                  Depois (proposta): {String(evidence.depois)}
                </p>
              )}
              <details className="mt-1 text-sm">
                <summary className="cursor-pointer">Evidência</summary>
                <ul>{Object.entries(evidence).map(([k, v]) => <li key={k}>{k}: {String(v)}</li>)}</ul>
              </details>
              {r.kind === "audience" && r.campaign_id && <p className="mt-2 text-sm"><Link className="underline" href={`/anuncios/${r.campaign_id}`}>Abrir a campanha para duplicar e testar</Link></p>}
              {editor && r.kind === "pause" && r.campaign_id && ["open", "accepted"].includes(r.status) && (
                pauseAuths(r.campaign_id).length ? (
                  <form action={requestChange} className="mt-2 flex flex-wrap gap-2">
                    <input type="hidden" name="campaign" value={r.campaign_id} /><input type="hidden" name="action" value="pause" />
                    <input type="hidden" name="authorization" value={pauseAuths(r.campaign_id)[0].id} />
                    <button className={ghostCls}>Pedir aprovação da pausa</button>
                  </form>
                ) : <p className="mt-2 text-sm text-stone-600">Para pedir a pausa, crie uma <Link className="underline" href="/anuncios/autorizacoes">autorização</Link> que inclua pausar.</p>
              )}
              {editor && r.status !== "applied" && (
                <form action={setStatus} className="mt-2 flex flex-wrap gap-2">
                  <input type="hidden" name="id" value={r.id} />
                  <button className={ghostCls} name="status" value="accepted">Aceitar</button>
                  <button className={ghostCls} name="status" value="applied">Já apliquei no gerenciador</button>
                  <button className={ghostCls} name="status" value="dismissed">Descartar</button>
                </form>
              )}
            </Card>
          );
          })}
        </div>
      ) : <Empty>Nenhuma recomendação.</Empty>}
      <Pagination page={page} hasNext={data.length > SIZE} base={base} />
      {editor && (
        <div className="mt-6">
          <Card title="Importar termos de pesquisa (CSV)">
            <p className="mb-2 text-sm text-stone-600">Colunas: data, campanha_id, termo, custo, cliques, conversoes.</p>
            <form action={importTerms} className="flex flex-wrap items-end gap-3">
              <Field label="Arquivo"><input type="file" name="file" accept=".csv,text/csv" required className={inputCls} /></Field>
              <button className={buttonCls}>Importar</button>
            </form>
          </Card>
        </div>
      )}
    </>
  );
}
