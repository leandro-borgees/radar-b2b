import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { access } from "@/modules/reports/data";
import { KINDS, kindOf, STATUS, type Refs } from "@/modules/studio/rules";
import { loadAsset, pieceMetrics } from "@/modules/studio/service";
import { changeStatus, reviewMedia, saveVersion } from "../actions";
import { MEDIA_CHECKS, MEDIA_KINDS, mediaState } from "@/modules/quality/media";
import { apiApproveAction, apiCheckAction, apiNotPublishedAction, apiRevokeAction, cancelScheduleAction, publishedAction, scheduleAction } from "../agencia-actions";
import { DELIVERY_STATE } from "@/modules/marketing/deliveries";
import { socialConnection } from "@/modules/marketing/meta-social";
import { loadPublications, PUBLISH_CHANNELS, publicationLabel, results } from "@/modules/marketing/publications";
import { isApiChannel, socialStatus } from "@/modules/marketing/social-adapter";

const ROLES = ["owner", "commercial_manager", "media", "sales"] as const;
const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export default async function AssetPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { id } = await params;
  const { supabase, workspace, role } = await requireContext(ROLES);
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const a = await loadAsset(supabase, workspace.id, id);
  if (!a) notFound();
  const refs = a.refs as Refs;
  const publications = await loadPublications(supabase, workspace.id, id);
  // Mesma regra dos relatórios: funil e receita só para quem já os vê.
  const can = access(role);
  const outcome = can.pipeline ? await results(adminClient(), workspace.id, publications.rows) : null;
  const metrics = await pieceMetrics(supabase, workspace.id, id);
  // O RLS já decidiu que o usuário vê a peça; o servidor só então assina a URL.
  const image = a.storage_path ? (await adminClient().storage.from("private-files").createSignedUrl(a.storage_path, 300)).data?.signedUrl : null;
  const social = publications.rows.some((p) => p.status === "scheduled" && isApiChannel(p.channel))
    ? await socialConnection(adminClient(), workspace.id) : null;
  // Só peças aprovadas do mesmo briefing completam a publicação (texto da imagem, imagem do texto).
  const siblings = social && a.brief_id ? ((await supabase.from("creative_assets").select("id,kind,version,is_simulation,body,storage_path")
    .eq("workspace_id", workspace.id).eq("brief_id", a.brief_id).in("status", ["approved", "exported"]).order("version", { ascending: false }).limit(50)).data ?? []) : [];
  const textChoices = siblings.filter((x) => !["image", "video", "mockup"].includes(x.kind) && x.body);
  const imageChoices = siblings.filter((x) => x.kind === "image" && x.storage_path);
  // Publicar por API é decisão de proprietário ou gestor.
  const canPublish = role === "owner" || role === "commercial_manager";
  const editable = a.brief_id && !["image", "video", "mockup"].includes(a.kind);
  const approver = role !== "sales";
  const media = MEDIA_KINDS.includes(a.kind) && a.storage_path ? await mediaState(adminClient(), workspace.id, a) : null;
  const mediaChecks = media === "pending" && Object.entries(MEDIA_CHECKS).map(([k, label]) => (
    <label key={k} className="flex w-full items-center gap-2 text-sm"><input type="checkbox" name="media" value={k} required /> {label}</label>
  ));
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
        {a.status === "in_review" && approver && (
          <form action={changeStatus} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="id" value={id} /><input type="hidden" name="to" value="approved" />
            {mediaChecks}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="checked" required /> Conferi marca, direitos e chamada para ação</label>
            <button className={buttonCls}>Aprovar</button>
          </form>
        )}
        {a.status === "in_review" && approver && move("rejected", "Recusar")}
        {(a.status === "approved" || a.status === "exported") && <a className={buttonCls} href={`/estudio/${id}/exportar`}>Exportar</a>}
      </div>
      {mediaChecks && (a.status === "approved" || a.status === "exported") && (
        <div className="mt-4">
          <Card title="Revisão do arquivo (obrigatória antes de publicar)">
            {approver ? (
              <form action={reviewMedia} className="grid gap-2">
                <input type="hidden" name="id" value={id} />{mediaChecks}
                <div><button className={buttonCls}>Registrar revisão</button></div>
              </form>
            ) : <p className="text-sm">Aguardando a revisão de quem aprova.</p>}
          </Card>
        </div>
      )}
      {publications.available && (publications.rows.length > 0 || a.status === "approved" || a.status === "exported") && (
        <div className="mt-4">
          <Card title="Agendamento e publicação">
            <p className="mb-2 text-sm text-stone-600">Sem autorização de envio por API, exporte no horário, publique na sua conta e registre o endereço.</p>
            {publications.rows.map((p) => {
              const r = outcome?.get(p.id);
              const fields = <><input type="hidden" name="id" value={p.id} /><input type="hidden" name="asset_id" value={id} /></>;
              return (
                <div key={p.id} className="mb-3 grid gap-2 border-b pb-3 text-sm">
                  <p>{PUBLISH_CHANNELS[p.channel]?.label ?? p.channel} · {new Date(p.scheduled_at).toLocaleString("pt-BR", { timeZone: workspace.timezone })} · <Badge>{publicationLabel(p)}</Badge></p>
                  {p.tracked_url && <p className="break-all">Link com UTM: {p.tracked_url}</p>}
                  {p.status === "scheduled" && <p className="text-stone-600">{socialStatus(p.channel, social).message}</p>}
                  {p.api && (
                    <div className="grid gap-2">
                      <p><Badge tone={p.api.state === "published" ? "good" : p.api.state === "failed" || p.api.state === "uncertain" ? "bad" : "warn"}>{DELIVERY_STATE[p.api.state]}</Badge>{p.api.error ? ` ${p.api.error}` : ""}</p>
                      {canPublish && (p.api.state === "approved" || p.api.state === "uncertain") && (
                        <div className="flex flex-wrap gap-2">
                          {(p.api.state === "approved" ? [[apiRevokeAction, "Retirar autorização"]] as const : [[apiCheckAction, "Conferir na Meta"], [apiNotPublishedAction, "Conferi: não foi publicado"]] as const).map(([action, label]) => (
                            <form key={label} action={action}>{fields}<input type="hidden" name="delivery_id" value={p.api!.id} /><button className={ghostCls}>{label}</button></form>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {p.status === "scheduled" && canPublish && socialStatus(p.channel, social).configured && !["approved", "sending", "uncertain"].includes(p.api?.state ?? "") && (
                    <form action={apiApproveAction} className="grid gap-2">{fields}
                      {a.kind === "image" ? (
                        <select aria-label="Texto da publicação" name="text_asset_id" required className={inputCls}><option value="">Escolha o texto aprovado</option>
                          {textChoices.map((x) => <option key={x.id} value={x.id}>Versão {x.version}: {x.body!.slice(0, 60)}</option>)}</select>
                      ) : (
                        <select aria-label="Imagem da publicação" name="image_asset_id" required={p.channel === "instagram"} className={inputCls}><option value="">Sem imagem</option>
                          {imageChoices.map((x) => <option key={x.id} value={x.id}>Imagem versão {x.version}{x.is_simulation ? " (ilustração)" : ""}</option>)}</select>
                      )}
                      <label className="flex items-center gap-2"><input type="checkbox" name="rights" required /> Conferi conta, texto e imagem, e há direito de uso</label>
                      <label className="flex items-center gap-2"><input type="checkbox" name="illustration" /> Se a imagem for ilustração, não será apresentada como foto do produto</label>
                      <div><button className={buttonCls}>Autorizar envio por API para {p.channel === "instagram" ? social?.config.igUsername : social?.config.pageName}</button></div>
                    </form>
                  )}
                  <p>{!outcome ? "Seu papel não vê o funil: resultados não são exibidos." : r
                    ? `Pelo link: ${r.leads} pedido(s) no site, ${r.opportunities} oportunidade(s), ${r.orders} pedido(s) válido(s)${can.finance ? `, ${money(r.revenueCents)}` : ""}.`
                    : "Sem link rastreável: resultado sem dados."}</p>
                  {p.status === "scheduled" && approver && (
                    <div className="flex flex-wrap gap-2">
                      <form action={publishedAction} className="flex flex-wrap gap-2">{fields}<input aria-label="Endereço da publicação" name="url" type="url" required placeholder="https://…" className={inputCls} /><button className={ghostCls}>Registrar publicação manual</button></form>
                      <form action={cancelScheduleAction} className="flex flex-wrap gap-2">{fields}<input aria-label="Motivo do cancelamento" name="reason" placeholder="Motivo" className={inputCls} /><button className={ghostCls}>Cancelar</button></form>
                    </div>
                  )}
                  {p.published_url && <a className="underline" href={p.published_url} rel="noreferrer noopener" target="_blank">{p.api?.state === "published" ? "Ver publicação" : "Ver publicação informada"}</a>}
                </div>
              );
            })}
            {approver && (a.status === "approved" || a.status === "exported") && (
              <form action={scheduleAction} className="grid gap-2 sm:grid-cols-4">
                <input type="hidden" name="asset_id" value={id} />
                <select aria-label="Canal" name="channel" className={inputCls}>{Object.entries(PUBLISH_CHANNELS).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}</select>
                <input aria-label="Data e hora" name="at" type="datetime-local" required className={inputCls} />
                <input aria-label="Página de destino" name="url" type="url" placeholder="Página de destino (para medir)" className={inputCls} />
                <button className={ghostCls}>Agendar</button>
              </form>
            )}
          </Card>
        </div>
      )}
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
