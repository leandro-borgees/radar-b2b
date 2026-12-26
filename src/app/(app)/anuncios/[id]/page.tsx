import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { flag } from "@/lib/env";
import { brl, date } from "@/lib/format";
import { approvalValid, type CampaignRow } from "@/modules/ads/gate";
import type { PostCheck } from "@/modules/ads/check";
import { applyPiece, PIECE_KINDS, storageDownload, usableImage } from "@/modules/ads/studio-piece";
import { adminClient } from "@/lib/supabase/admin";
import { sha256 } from "@/lib/crypto";
import { loadAsset } from "@/modules/studio/service";
import { ALLOWED_POSITIONS } from "@/modules/ads/placements";
import { googleSpecSchema, instagramSpecSchema, specHash, SUGGESTED_KEYWORDS, validateCampaign, WHATSAPP_BLOCK_REASON } from "@/modules/ads/spec";
import { approveBudget, duplicateCampaign, publish, recheckRemote, reviewContent, saveCampaign, useImage, usePiece } from "../actions";
import { CHANNEL, STATUS } from "../labels";

const POSITION: Record<string, string> = { stream: "Feed", story: "Stories", reels: "Reels" };
const money = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");

function Area({ label, name, value, rows = 4 }: { label: string; name: string; value: string[] | string; rows?: number }) {
  return (
    <Field label={label}>
      <textarea name={name} rows={rows} defaultValue={Array.isArray(value) ? value.join("\n") : value} className={inputCls} />
    </Field>
  );
}
function Input({ label, name, value }: { label: string; name: string; value: string | number }) {
  return <Field label={label}><input name={name} defaultValue={value} className={inputCls} /></Field>;
}

function GoogleFields({ spec }: { spec: unknown }) {
  const s = googleSpecSchema.parse(spec);
  const empty = { name: "", keywords: [], negatives: [], finalUrl: "", path1: "", path2: "", headlines: [], descriptions: [] };
  const groups = [...s.adGroups, empty];
  return (
    <>
      <div className="grid gap-3 md:grid-cols-3">
        <Input label="Localizações (IDs de geo target; Brasil costuma ser 2076, confira)" name="geo" value={s.geoTargetIds.join(", ")} />
        <Input label="Idioma (ID; 1014 = português)" name="language" value={s.languageId} />
        <Input label="CPC máximo (R$)" name="cpc" value={s.cpcBidCents ? money(s.cpcBidCents) : ""} />
      </div>
      <label className="flex gap-2 text-sm"><input type="checkbox" name="partners" defaultChecked={s.searchPartners} /> Incluir parceiros de pesquisa do Google</label>
      <Area label="Negativas da campanha (uma por linha)" name="negatives" value={s.negatives} />
      <input type="hidden" name="groups" value={groups.length} />
      {groups.map((g, i) => (
        <fieldset key={i} className="space-y-3 rounded-md border border-stone-200 p-3">
          <legend className="px-1 text-sm font-medium">{i < s.adGroups.length ? `Grupo ${i + 1}` : "Novo grupo (opcional)"}</legend>
          <Input label="Nome do grupo (apague tudo para remover)" name={`g${i}_name`} value={g.name} />
          <div className="grid gap-3 md:grid-cols-2">
            <Area label={'Palavras-chave: [exata], "frase", ampla'} name={`g${i}_keywords`} value={g.keywords} />
            <Area label="Negativas do grupo" name={`g${i}_negatives`} value={g.negatives} />
            <Area label="Títulos (3 a 15, até 30 caracteres)" name={`g${i}_headlines`} value={g.headlines} rows={6} />
            <Area label="Descrições (2 a 4, até 90 caracteres)" name={`g${i}_descriptions`} value={g.descriptions} rows={6} />
          </div>
          <Input label="Destino (URL https)" name={`g${i}_url`} value={g.finalUrl} />
          <div className="grid gap-3 md:grid-cols-2">
            <Input label="Caminho 1 (até 15)" name={`g${i}_path1`} value={g.path1} />
            <Input label="Caminho 2 (até 15)" name={`g${i}_path2`} value={g.path2} />
          </div>
        </fieldset>
      ))}
      <p className="text-xs text-stone-600">Sugestões de palavras: {SUGGESTED_KEYWORDS.join("; ")}.</p>
    </>
  );
}

function InstagramFields({ spec }: { spec: unknown }) {
  const s = instagramSpecSchema.parse(spec);
  return (
    <>
      <Field label="Destino">
        <select name="destination" defaultValue={s.destination} className={inputCls}>
          <option value="website">Site</option>
          <option value="whatsapp">WhatsApp (bloqueado para publicação)</option>
        </select>
      </Field>
      <p className="text-xs text-stone-600">{WHATSAPP_BLOCK_REASON}</p>
      <Input label="URL do site (https)" name="linkUrl" value={s.linkUrl} />
      <Area label="Texto principal" name="primaryText" value={s.primaryText} />
      <Input label="Título" name="headline" value={s.headline} />
      <div className="grid gap-3 md:grid-cols-2">
        <Input label="Hash da imagem na conta de anúncios" name="imageHash" value={s.imageHash} />
        <Input label="ou URL https da imagem" name="imageUrl" value={s.imageUrl} />
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <Input label="Países (siglas)" name="countries" value={s.countries.join(", ")} />
        <Input label="Idade mínima" name="ageMin" value={s.ageMin} />
        <Input label="Idade máxima" name="ageMax" value={s.ageMax} />
      </div>
      <fieldset className="text-sm">
        <legend className="mb-1 text-stone-700">Posições (somente Instagram; posicionamento automático não é permitido)</legend>
        <div className="flex gap-4">
          {ALLOWED_POSITIONS.map((p) => (
            <label key={p} className="flex gap-1">
              <input type="checkbox" name="positions" value={p} defaultChecked={s.instagram_positions.includes(p)} /> {POSITION[p]}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string; peca?: string; grupo?: string; imagem?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const { data } = await supabase.from("campaigns").select("*").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!data) notFound();
  const c = data as CampaignRow;
  const piecesQuery = supabase.from("creative_assets").select("id,kind,version,body").eq("workspace_id", workspace.id)
    .in("kind", PIECE_KINDS).in("status", ["approved", "exported"]).eq("is_simulation", false)
    .order("created_at", { ascending: false }).limit(30);
  const approvedLog = supabase.from("campaign_changes").select("change").eq("workspace_id", workspace.id).eq("campaign_id", id)
    .contains("change", { type: "budget_approved" }).order("created_at", { ascending: false }).limit(1);
  const [pieces, lastApproved, chosen] = await Promise.all([
    piecesQuery, approvedLog, sp.peca && /^[0-9a-f-]{36}$/.test(sp.peca) ? loadAsset(supabase, workspace.id, sp.peca) : null,
  ]);
  const group = Math.max(0, (Number(sp.grupo) || 1) - 1);
  const [connections, changes] = await Promise.all([
    supabase.from("connections").select("id,display_name,status").eq("workspace_id", workspace.id)
      .eq("provider", c.channel === "google_search" ? "google_ads" : "instagram_ads").order("display_name"),
    supabase.from("campaign_changes").select("id,change,created_at").eq("workspace_id", workspace.id)
      .eq("campaign_id", id).order("created_at", { ascending: false }).limit(20),
  ]);
  const problems = validateCampaign(c);
  const editable = (role === "owner" || role === "media") && !c.external_id && c.status !== "publishing";
  const approved = approvalValid(c);
  const hidden = <input type="hidden" name="id" value={c.id} />;
  const attached = c.channel === "instagram" ? instagramSpecSchema.safeParse(c.spec).data?.studioImage : undefined;
  const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/.test(v) ? v : null);
  const [images, attachedAsset, pickedAsset] = await Promise.all([
    supabase.from("creative_assets").select("id,version,format,created_at").eq("workspace_id", workspace.id).eq("kind", "image")
      .in("status", ["approved", "exported"]).order("created_at", { ascending: false }).limit(30),
    attached ? loadAsset(supabase, workspace.id, attached.assetId) : null,
    editable && c.channel === "instagram" && uuid(sp.imagem) ? loadAsset(supabase, workspace.id, uuid(sp.imagem)!) : null,
  ]);
  // O acesso já passou pela RLS na leitura da peça; o arquivo privado é lido pelo servidor.
  const attachedUrl = attachedAsset?.storage_path
    ? (await adminClient().storage.from("private-files").createSignedUrl(attachedAsset.storage_path, 300)).data?.signedUrl : null;
  const picked = usableImage(pickedAsset) ? pickedAsset : null;
  const pickedBytes = picked ? await storageDownload(adminClient())(picked.storage_path).catch(() => null) : null;
  const preview = editable && chosen ? applyPiece(c.channel, c.spec, chosen, group) : null;
  const current = { name: c.name, daily_budget_cents: Number(c.daily_budget_cents), spec: c.spec };
  const snapshot = (lastApproved.data?.[0]?.change as { snapshot?: unknown } | undefined)?.snapshot;
  const remote = (c.effective_config as { postCheck?: PostCheck } | null)?.postCheck;
  return (
    <>
      <PageHeader title={c.name} hint={`${CHANNEL[c.channel]} · ${brl(c.daily_budget_cents)} por dia`}>
        <Link className={ghostCls} href="/anuncios">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <div className="space-y-4">
        <Card title="Situação">
          <p className="flex flex-wrap gap-2">
            <Badge tone={c.status === "error" ? "bad" : "neutral"}>{STATUS[c.status]}</Badge>
            <Badge tone={approved ? "good" : "warn"}>{approved ? `Verba aprovada em ${date(c.approved_at, workspace.timezone)}` : "Sem aprovação de verba válida"}</Badge>
            {!flag("ALLOW_LIVE_ADS") && <Badge tone="warn">Simulação</Badge>}
          </p>
          {c.last_error && <p className="mt-2 text-sm text-red-900">{c.last_error}</p>}
          {c.external_id && <p className="mt-2 text-sm">ID na plataforma: {c.external_id}. Ativação e alterações são feitas no gerenciador da plataforma.</p>}
          {c.external_id && (
            <p className="mt-2 text-sm">
              Conferência na plataforma: {remote ? `${REMOTE[remote.status]} em ${date(remote.at, workspace.timezone)}. ${remote.detail}` : "não conferido."}
            </p>
          )}
          {!approved && !c.external_id && (
            <details className="mt-2 text-sm" open>
              <summary className="cursor-pointer">{snapshot ? "O que mudou desde a última aprovação" : "O que será aprovado"}</summary>
              <Diff before={snapshot ?? {}} after={current} />
            </details>
          )}
          {!!problems.length && <ul className="mt-2 list-disc pl-5 text-sm text-amber-900">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <div className="mt-3 flex flex-wrap gap-2">
            {role === "owner" && !c.external_id && !approved && !problems.length && (
              <form action={approveBudget}>
                {hidden}<input type="hidden" name="hash" value={specHash(c)} />
                <button className={buttonCls}>Aprovar verba de {brl(c.daily_budget_cents)} por dia</button>
              </form>
            )}
            {role === "owner" && !c.external_id && (
              <form action={publish}>
                {hidden}<button className={buttonCls}>{flag("ALLOW_LIVE_ADS") ? "Criar na plataforma (pausada)" : "Simular publicação"}</button>
              </form>
            )}
            {(role === "owner" || role === "media") && !problems.length && (
              <form action={reviewContent}>{hidden}<button className={ghostCls}>Conferir com o fiscal</button></form>
            )}
            {(role === "owner" || role === "media") && c.external_id && (
              <form action={recheckRemote}>{hidden}<button className={ghostCls}>Conferir na plataforma</button></form>
            )}
            {(role === "owner" || role === "media") && (
              <form action={duplicateCampaign}>{hidden}<button className={ghostCls}>Duplicar</button></form>
            )}
          </div>
        </Card>
        {editable && (
          <Card title="Usar peça aprovada do estúdio (texto)">
            {pieces.data?.length ? (
              <form className="flex flex-wrap items-end gap-3">
                <Field label="Peça">
                  <select name="peca" defaultValue={sp.peca ?? ""} className={inputCls}>
                    {pieces.data.map((p) => <option key={p.id} value={p.id}>v{p.version} · {String(p.body ?? "").slice(0, 70)}</option>)}
                  </select>
                </Field>
                {c.channel === "google_search" && (
                  <Field label="Grupo (número)"><input name="grupo" type="number" min={1} defaultValue={group + 1} className={inputCls} /></Field>
                )}
                <button className={ghostCls}>Ver antes e depois</button>
              </form>
            ) : <p className="text-sm text-stone-600">Nenhuma peça de texto aprovada.</p>}
            {preview && "error" in preview && <p role="alert" className="mt-2 text-sm text-red-900">{preview.error}</p>}
            {preview && "spec" in preview && (
              <form action={usePiece} className="mt-3 space-y-2 text-sm">
                {hidden}
                <input type="hidden" name="piece" value={chosen!.id} />
                <input type="hidden" name="piece_hash" value={sha256(chosen!.body ?? "")} />
                <input type="hidden" name="hash" value={specHash(c)} />
                <input type="hidden" name="group" value={group} />
                <Diff before={current} after={{ ...current, spec: preview.spec }} />
                <button className={buttonCls}>Aplicar ao rascunho</button>
              </form>
            )}
          </Card>
        )}
        {c.channel === "google_search" ? (
          editable && <Card title="Imagem"><p className="text-sm text-stone-600">O anúncio de pesquisa responsivo do Google, o tipo criado aqui, é só texto: não aceita imagem.</p></Card>
        ) : (editable || attached) && (
          <Card title="Imagem do anúncio">
            {attached && (
              <figure className="mb-3 text-sm">
                {attachedUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- URL assinada e temporária
                  <img src={attachedUrl} alt="Imagem anexada ao anúncio" className="max-h-80 rounded-md" />
                ) : <p role="alert" className="text-red-900">Não foi possível carregar a imagem anexada.</p>}
                <figcaption>Imagem do estúdio anexada: versão {attached.version} (arquivo {attached.sha256.slice(0, 8)}). A aprovação da verba cobre este arquivo.
                  {attachedAsset?.is_simulation && " Ilustração: não é foto do produto."}</figcaption>
              </figure>
            )}
            {editable && (images.data?.length ? (
              <form className="flex flex-wrap items-end gap-3">
                <Field label="Imagem aprovada no estúdio">
                  <select name="imagem" defaultValue={sp.imagem ?? ""} className={inputCls}>
                    {images.data.map((i) => <option key={i.id} value={i.id}>v{i.version} · {i.format} · {date(i.created_at, workspace.timezone)}</option>)}
                  </select>
                </Field>
                <button className={ghostCls}>Ver prévia</button>
              </form>
            ) : <p className="text-sm text-stone-600">Nenhuma imagem aprovada no estúdio.</p>)}
            {picked && !pickedBytes && <p role="alert" className="mt-2 text-sm text-red-900">Não foi possível ler o arquivo da imagem escolhida.</p>}
            {picked && pickedBytes && (
              <form action={useImage} className="mt-3 space-y-2 text-sm">
                {hidden}
                <input type="hidden" name="image" value={picked.id} />
                <input type="hidden" name="sha" value={sha256(pickedBytes)} />
                <input type="hidden" name="hash" value={specHash(c)} />
                {/* eslint-disable-next-line @next/next/no-img-element -- prévia dos mesmos bytes que o hash cobre */}
                <img src={`data:image/png;base64,${Buffer.from(pickedBytes).toString("base64")}`} alt="Prévia da imagem escolhida" className="max-h-80 rounded-md" />
                {picked.is_simulation && (
                  <label className="flex gap-2"><input type="checkbox" name="ilustracao" required /> Sei que é uma ilustração (não é foto do produto) e quero usá-la no anúncio</label>
                )}
                <button className={buttonCls}>Usar esta imagem</button>
              </form>
            )}
          </Card>
        )}
        <Card title="Conteúdo">
          <form action={saveCampaign}>
            {hidden}
            <fieldset disabled={!editable} className="space-y-3">
              <div className="grid gap-3 md:grid-cols-3">
                <Input label="Nome" name="name" value={c.name} />
                <Input label="Orçamento diário (R$)" name="budget" value={money(Number(c.daily_budget_cents))} />
                <Field label="Conta de anúncios">
                  <select name="connection" defaultValue={c.connection_id ?? ""} className={inputCls}>
                    <option value="">Nenhuma</option>
                    {connections.data?.map((x) => <option key={x.id} value={x.id}>{x.display_name}</option>)}
                  </select>
                </Field>
              </div>
              {c.channel === "google_search" ? <GoogleFields spec={c.spec} /> : <InstagramFields spec={c.spec} />}
              {editable && <button className={buttonCls}>Salvar rascunho</button>}
            </fieldset>
          </form>
        </Card>
        <Card title="Histórico">
          {changes.data?.length ? (
            <ul className="space-y-1 text-sm">
              {changes.data.map((h) => {
                const change = h.change as { type?: string; blockers?: string[]; message?: string };
                return (
                  <li key={h.id}>
                    {date(h.created_at, workspace.timezone)} · {HISTORY[change.type ?? ""] ?? change.type}
                    {change.message ? `: ${change.message}` : ""}{change.blockers ? `: ${change.blockers.join(" ")}` : ""}
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-stone-600">Sem alterações registradas.</p>}
        </Card>
      </div>
    </>
  );
}

const REMOTE = { conferido: "conferido", divergente: "DIVERGENTE", nao_conferido: "não conferido" } as const;

function flatten(v: unknown, path = "", out = new Map<string, string>()) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v)) {
      const s = x as { version?: number; hash?: string };
      if (k === "studioImage") out.set("imagem do estúdio", `versão ${s.version} (arquivo ${(x as { sha256?: string }).sha256?.slice(0, 8)})`);
      else if (k === "studio") out.set("peça do estúdio", `versão ${s.version} (${s.hash?.slice(0, 8)})`);
      else flatten(x, path ? `${path}.${k}` : k, out);
    }
  } else if (Array.isArray(v) && v.some((x) => x && typeof x === "object")) {
    v.forEach((x, i) => flatten(x, `${path}.${i + 1}`, out));
  } else out.set(path, Array.isArray(v) ? v.join(" | ") : String(v ?? ""));
  return out;
}
function Diff({ before, after }: { before: unknown; after: unknown }) {
  const a = flatten(before), b = flatten(after);
  const keys = [...new Set([...a.keys(), ...b.keys()])].filter((k) => k && (a.get(k) ?? "") !== (b.get(k) ?? ""));
  if (!keys.length) return <p className="text-stone-600">Sem diferença.</p>;
  return (
    <ul className="space-y-1">
      {keys.map((k) => (
        <li key={k} className="break-words"><b>{k}</b><br />antes: {a.get(k) || "(vazio)"}<br />depois: {b.get(k) || "(vazio)"}</li>
      ))}
    </ul>
  );
}

const HISTORY: Record<string, string> = {
  post_check: "Conferência na plataforma",
  created: "Rascunho criado", edited: "Editada", budget_approved: "Verba aprovada", duplicated: "Criada por duplicação",
  simulation: "Simulação (nada enviado)", published_paused: "Criada pausada na plataforma", publish_error: "Erro ao publicar",
};
