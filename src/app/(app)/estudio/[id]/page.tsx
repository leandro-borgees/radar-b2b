import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { KINDS, kindOf, STATUS, type Refs } from "@/modules/studio/rules";
import { loadAsset, pieceMetrics } from "@/modules/studio/service";
import { changeStatus, saveVersion } from "../actions";

const ROLES = ["owner", "commercial_manager", "media", "sales"] as const;
const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export default async function AssetPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { id } = await params;
  const { supabase, workspace, role } = await requireContext(ROLES);
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const a = await loadAsset(supabase, workspace.id, id);
  if (!a) notFound();
  const refs = a.refs as Refs;
  const metrics = await pieceMetrics(supabase, workspace.id, id);
  // O RLS já decidiu que o usuário vê a peça; o servidor só então assina a URL.
  const image = a.storage_path ? (await adminClient().storage.from("private-files").createSignedUrl(a.storage_path, 300)).data?.signedUrl : null;
  const editable = a.brief_id && !["image", "video", "mockup"].includes(a.kind);
  const approver = role !== "sales";
  const move = (to: string, label: string, cls = ghostCls) => (
    <form action={changeStatus}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="to" value={to} />
      <button className={cls}>{label}</button>
    </form>
  );
  const history: [string, string | null][] = [
    ["Origem", a.source === "ai" ? "IA" : a.source === "rules" ? "Regras (modelo fixo com dados do catálogo)" : "Envio"],
    ["Provedor", a.provider], ["Modelo", a.model],
    ["Custo", a.cost_micros == null ? null : `US$ ${(a.cost_micros / 1e6).toFixed(4)}`],
    ["Licença", a.license_note], ["Produto de referência", refs.productId ?? null],
    ["Criado em", new Date(a.created_at).toLocaleString("pt-BR", { timeZone: workspace.timezone })],
  ];

  return (
    <>
      <PageHeader title={`${KINDS[kindOf(a)]} — versão ${a.version}`} hint={a.format ? `Formato ${a.format}` : undefined}>
        <Link className={ghostCls} href={a.brief_id ? `/estudio/briefing/${a.brief_id}` : "/estudio"}>Voltar</Link>
      </PageHeader>
      <Flash params={await searchParams} />
      <p className="mb-3 flex flex-wrap gap-2">
        <Badge>{STATUS[a.status]}</Badge>
        {a.source === "rules" && <Badge tone="warn">Gerado por regras</Badge>}
        {a.is_simulation && <Badge tone="warn">Simulação — não é foto do produto</Badge>}
      </p>
      {!!refs.flags?.length && (
        <div role="alert" className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          Sem base no cadastro (bloqueia revisão e aprovação):
          <ul className="list-disc pl-5">{refs.flags.map((f) => <li key={f.code + f.excerpt}>{f.label}: “{f.excerpt}”</li>)}</ul>
        </div>
      )}
      <Card title="Conteúdo">
        {image && a.kind === "video" && <video src={image} controls className="max-h-[32rem] rounded-md" />}
        {image && a.kind !== "video" && (
          // eslint-disable-next-line @next/next/no-img-element -- URL assinada e temporária
          <img src={image} alt="Imagem do material" className="max-h-[32rem] rounded-md" />
        )}
        {editable ? (
          <form action={saveVersion} className="grid gap-2">
            <input type="hidden" name="id" value={id} />
            <textarea aria-label="Texto do material" name="body" defaultValue={a.body ?? ""} rows={14} maxLength={8000} className={inputCls} />
            <button className={ghostCls}>Salvar como nova versão</button>
          </form>
        ) : a.body && <pre className="whitespace-pre-wrap text-sm">{a.body}</pre>}
      </Card>
      <div className="mt-3 flex flex-wrap gap-2">
        {(a.status === "draft" || a.status === "rejected") && move("in_review", "Enviar para revisão", buttonCls)}
        {a.status === "in_review" && approver && move("approved", "Aprovar", buttonCls)}
        {a.status === "in_review" && approver && move("rejected", "Recusar")}
        {(a.status === "approved" || a.status === "exported") && <a className={buttonCls} href={`/estudio/${id}/exportar`}>Exportar</a>}
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Card title="Histórico">
          <dl className="text-sm">{history.map(([k, v]) => <div key={k}><dt className="inline text-stone-600">{k}: </dt><dd className="inline break-all">{v ?? "não informado"}</dd></div>)}</dl>
          {a.parent_id && <Link className="text-sm underline" href={`/estudio/${a.parent_id}`}>Versão anterior</Link>}
          {a.prompt && <details className="mt-2 text-sm"><summary>Prompt usado</summary><pre className="whitespace-pre-wrap">{a.prompt}</pre></details>}
        </Card>
        <Card title="Desempenho desta peça">
          {metrics ? (
            <p className="text-sm">{metrics.impressions} impressões · {metrics.clicks} cliques · {money(metrics.costCents)} em {metrics.days} registro(s) diário(s).</p>
          ) : <p className="text-sm text-stone-600">Sem dados.</p>}
        </Card>
      </div>
    </>
  );
}
