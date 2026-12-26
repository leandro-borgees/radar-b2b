/**
 * Ponto único para publicar em rede social por API. Facebook (Página) e Instagram (conta profissional),
 * só com ALLOW_LIVE_SOCIAL, conta conectada e autorização humana presa à versão da peça e à conta.
 * Os demais canais (inclusive LinkedIn, que exige aprovação própria do aplicativo) seguem manuais.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueue, type Job } from "@/lib/jobs";
import { sha256 } from "@/lib/crypto";
import { flag } from "@/lib/env";
import { ProviderError, type Fetch } from "@/modules/ads/http";
import { assertNotStopped } from "@/modules/maintenance/emergency";
import { loadAsset, type AssetRow } from "@/modules/studio/service";
import { definitelyRefused, errorText, loadDelivery, move, NEEDS_0060, record, type Delivery } from "./deliveries";
import {
  containerStatus, createContainer, findPost, pageToken, permalink, postToPage, publishContainer, socialConnection, userToken,
  type SocialConnection,
} from "./meta-social";
import { approvedAsset, PUBLISH_CHANNELS, type PublishChannel } from "./publications";

export const API_CHANNELS = ["facebook", "instagram"] as const;
export type ApiChannel = (typeof API_CHANNELS)[number];
export const isApiChannel = (c: string): c is ApiChannel => (API_CHANNELS as readonly string[]).includes(c);
export const liveSocial = () => flag("ALLOW_LIVE_SOCIAL");
/** Depois disto o horário aprovado foi perdido: nada sai atrasado sem nova autorização. */
const LATE_MS = 6 * 3_600_000;
const BUCKET = "private-files";

export function socialStatus(channel: PublishChannel, conn?: SocialConnection | null): { configured: boolean; message: string } {
  const label = PUBLISH_CHANNELS[channel]?.label ?? channel;
  const manual = "Publique manualmente e registre o endereço.";
  const no = (why: string) => ({ configured: false, message: `Publicação automática em ${label}: ${why} ${manual}` });
  if (!isApiChannel(channel)) return no("não configurado.");
  if (!liveSocial()) return no("desligada (ALLOW_LIVE_SOCIAL).");
  if (conn?.status !== "connected" || !conn.config.pageId) return no("conta não conectada.");
  if (channel === "instagram" && !conn.config.igUserId) return no("a Página escolhida não tem conta profissional do Instagram.");
  if (channel === "instagram" && !conn.permissions.includes("instagram_content_publish")) return no("falta a permissão de publicar no Instagram.");
  return { configured: true, message: `Publicação automática em ${label} disponível: exige autorização de quem aprova.` };
}

export type Jpeg = { bytes: Uint8Array; width: number; height: number };
export type Storage = {
  download: (path: string) => Promise<Uint8Array>;
  upload: (path: string, bytes: Uint8Array, contentType: string) => Promise<void>;
  remove: (path: string) => Promise<void>;
  signedUrl: (path: string) => Promise<string>;
};
export type Deps = { fetch: Fetch; storage: Storage; toJpeg: (bytes: Uint8Array) => Promise<Jpeg>; now?: () => Date; sleep?: (ms: number) => Promise<void> };

export function realDeps(db: SupabaseClient): Deps {
  const bucket = () => db.storage.from(BUCKET);
  return {
    fetch,
    storage: {
      download: async (path) => {
        const r = await bucket().download(path);
        if (r.error) throw new Error("Arquivo da peça indisponível.");
        return new Uint8Array(await r.data.arrayBuffer());
      },
      upload: async (path, bytes, contentType) => {
        const r = await bucket().upload(path, bytes, { contentType, upsert: true });
        if (r.error) throw new Error("Não foi possível preparar a imagem.");
      },
      remove: async (path) => { await bucket().remove([path]); },
      // Endereço temporário só para a Meta buscar o arquivo; não é gravado nem registrado em log.
      signedUrl: async (path) => {
        const r = await bucket().createSignedUrl(path, 3600);
        if (!r.data) throw new Error("Não foi possível preparar a imagem.");
        return r.data.signedUrl;
      },
    },
    toJpeg: async (bytes) => {
      // O Instagram só aceita JPEG e o estúdio gera PNG. `sharp` vem com o Next.
      const sharp = (await import("sharp").catch(() => null))?.default;
      if (!sharp) throw new Error("Conversão para JPEG indisponível neste servidor.");
      const r = await sharp(bytes).flatten({ background: "#ffffff" }).resize({ width: 1440, withoutEnlargement: true })
        .jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
      return { bytes: new Uint8Array(r.data), width: r.info.width, height: r.info.height };
    },
  };
}

type Pub = { id: string; asset_id: string; channel: string; status: string; scheduled_at: string; tracked_url: string | null };
async function loadPub(db: SupabaseClient, ws: string, id: string) {
  const { data, error } = await db.from("piece_publications").select("id,asset_id,channel,status,scheduled_at,tracked_url")
    .eq("workspace_id", ws).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as unknown as Pub | null;
}

type Content = { message: string; text: AssetRow | null; image: (AssetRow & { storage_path: string }) | null; bytes: Uint8Array | null; jpeg: Jpeg | null; hash: string };

/** Monta exatamente o que sairá, reconferindo cada peça (versão, cadastro, marca e conferência). */
async function compose(db: SupabaseClient, ws: string, pub: Pub, ids: { text: string | null; image: string | null }, deps: Deps): Promise<Content | { error: string }> {
  const channel = pub.channel as ApiChannel;
  const base = await loadAsset(db, ws, pub.asset_id);
  if (!base) return { error: "Peça não encontrada." };
  const parts: { text: AssetRow | null; image: (AssetRow & { storage_path: string }) | null } = { text: null, image: null };
  for (const [slot, id] of [["text", ids.text], ["image", ids.image]] as const) {
    if (!id) continue;
    const res = await approvedAsset(db, ws, id);
    if ("error" in res) return { error: res.error! };
    const a = res.asset!;
    if (a.brief_id !== base.brief_id) return { error: "Texto e imagem precisam ser do mesmo briefing." };
    if (slot === "image") {
      if (a.kind !== "image" || !a.storage_path) return { error: "Por API só sai imagem pronta do estúdio (vídeo e mockup seguem manuais)." };
      parts.image = a as AssetRow & { storage_path: string };
    } else {
      if (["image", "video", "mockup"].includes(a.kind) || !a.body?.trim()) return { error: "Escolha um texto aprovado." };
      parts.text = a;
    }
  }
  if (![parts.text?.id, parts.image?.id].includes(base.id)) return { error: "A peça agendada precisa fazer parte da publicação." };
  const body = (parts.text?.body ?? "").replace(/\r\n/g, "\n").trim();
  // No Instagram o link da legenda não é clicável.
  const message = channel === "facebook" && pub.tracked_url ? [body, pub.tracked_url].filter(Boolean).join("\n\n") : body;
  if (!message) return { error: "Escolha o texto da publicação." };
  if (channel === "instagram") {
    if (!parts.image) return { error: "O Instagram exige uma imagem." };
    if (message.length > 2200 || (message.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0) > 30 || (message.match(/@\w+/g)?.length ?? 0) > 20) {
      return { error: "Legenda acima do limite do Instagram (2200 caracteres, 30 hashtags, 20 menções)." };
    }
  }
  const bytes = parts.image ? await deps.storage.download(parts.image.storage_path) : null;
  let jpeg: Jpeg | null = null;
  if (channel === "instagram") {
    jpeg = await deps.toJpeg(bytes!);
    const ratio = jpeg.width / jpeg.height;
    if (jpeg.width < 320 || ratio < 0.8 || ratio > 1.91) return { error: "O Instagram aceita imagem entre 4:5 e 1,91:1, com ao menos 320 px de largura." };
    if (jpeg.bytes.length > 8 * 1024 * 1024) return { error: "Imagem acima de 8 MB." };
  }
  const hash = sha256(JSON.stringify([
    channel, message, pub.scheduled_at && new Date(pub.scheduled_at).toISOString(),
    // Direitos entram no hash: mudar a licença ou a natureza da peça derruba a autorização.
    parts.text && [parts.text.id, parts.text.version, parts.text.license_note, parts.text.is_simulation],
    parts.image && [parts.image.id, parts.image.version, parts.image.license_note, parts.image.is_simulation, sha256(Buffer.from(bytes!).toString("base64"))],
  ]));
  return { message, ...parts, bytes, jpeg, hash };
}

const targetOf = (conn: SocialConnection, channel: ApiChannel) => (channel === "instagram" ? conn.config.igUserId : conn.config.pageId) ?? "";

/** Autorização humana: fixa conta, versões, texto final, imagem e janela, e agenda o envio. */
export async function approveForApi(db: SupabaseClient, ws: string, userId: string, input: {
  publicationId: string; textAssetId?: string | null; imageAssetId?: string | null; rights: boolean; illustration?: boolean;
}, deps: Deps = realDeps(db)) {
  const now = deps.now?.() ?? new Date();
  const pub = await loadPub(db, ws, input.publicationId);
  if (pub?.status !== "scheduled") return { error: "Este agendamento não está em aberto." };
  if (!isApiChannel(pub.channel)) return { error: "Este canal só tem publicação manual." };
  if (!input.rights) return { error: "Confirme que há direito de uso do texto e da imagem." };
  const conn = await socialConnection(db, ws);
  const status = socialStatus(pub.channel, conn);
  if (!status.configured) return { error: status.message };
  const expires = new Date(Math.max(Date.parse(pub.scheduled_at), now.getTime()) + LATE_MS);
  if (Date.parse(pub.scheduled_at) + LATE_MS < now.getTime()) return { error: "O horário deste agendamento já passou. Cancele e agende de novo." };
  const base = await loadAsset(db, ws, pub.asset_id);
  const isImage = base?.kind === "image";
  const ids = { text: input.textAssetId || (isImage ? null : pub.asset_id), image: input.imageAssetId || (isImage ? pub.asset_id : null) };
  const content = await compose(db, ws, pub, ids, deps).catch((e) => ({ error: errorText(e) }));
  if ("error" in content) return { error: content.error };
  if (content.image?.is_simulation && !input.illustration) return { error: "A imagem é uma ilustração: confirme que ela não será apresentada como foto do produto." };
  const { data, error } = await db.from("social_deliveries").insert({
    workspace_id: ws, publication_id: pub.id, connection_id: conn!.id, target_id: targetOf(conn!, pub.channel),
    payload_hash: content.hash, text_asset_id: content.text?.id ?? null, image_asset_id: content.image?.id ?? null,
    approved_by: userId, approved_at: now.toISOString(), expires_at: expires.toISOString(),
  }).select("id").single();
  if (error) {
    if (error.code === "23505") return { error: "Esta publicação já tem um envio autorizado ou em andamento." };
    if (error.code === "42P01" || error.code === "PGRST205") return { error: NEEDS_0060 };
    throw new Error(error.message);
  }
  const id = (data as { id: string }).id;
  await enqueue(db, { workspaceId: ws, kind: "social.publish", payload: { deliveryId: id }, dedupeKey: `social.publish:${id}`, runAt: new Date(pub.scheduled_at) });
  return { id };
}

export async function revokeApproval(db: SupabaseClient, ws: string, deliveryId: string) {
  const d = await loadDelivery(db, ws, deliveryId);
  return d && await move(db, d, ["approved"], { state: "revoked" }) ? { ok: true as const } : { error: "Este envio já começou ou não está mais autorizado." };
}

/** Saída para o resultado incerto quando a pessoa olhou a rede e não há postagem. */
export async function confirmNotPublished(db: SupabaseClient, ws: string, deliveryId: string) {
  const d = await loadDelivery(db, ws, deliveryId);
  return d && await move(db, d, ["uncertain"], { state: "failed", error: "Conferido por uma pessoa: não foi publicado." })
    ? { ok: true as const } : { error: "Só um resultado incerto é encerrado assim." };
}

async function published(db: SupabaseClient, d: Delivery, remoteId: string, url: string | null, now: Date) {
  await record(db, d, { state: "published", remote_id: remoteId, remote_url: url, error: null });
  const { error } = await db.from("piece_publications")
    .update({ status: "published", published_url: url, published_by: d.approved_by, published_at: now.toISOString() })
    .eq("workspace_id", d.workspace_id).eq("id", d.publication_id!).neq("status", "published");
  if (error) throw new Error(error.message);
}

/** Tudo o que precisa continuar valendo no instante da chamada. Devolve o motivo para não enviar. */
async function blocked(db: SupabaseClient, d: Delivery, deps: Deps): Promise<{ error: string } | { pub: Pub; conn: SocialConnection; content: Content }> {
  const ws = d.workspace_id;
  if (!liveSocial()) return { error: "Publicação por API desligada (ALLOW_LIVE_SOCIAL)." };
  if (Date.parse(d.expires_at) < (deps.now?.() ?? new Date()).getTime()) return { error: "A janela autorizada passou. Autorize de novo." };
  const pub = await loadPub(db, ws, d.publication_id!);
  if (pub?.status !== "scheduled" || !isApiChannel(pub.channel)) return { error: "O agendamento foi cancelado ou já registrado." };
  const conn = await socialConnection(db, ws);
  if (conn?.status !== "connected" || conn.id !== d.connection_id || targetOf(conn, pub.channel) !== d.target_id) {
    return { error: "A conta autorizada foi desconectada ou trocada." };
  }
  const content = await compose(db, ws, pub, { text: d.text_asset_id, image: d.image_asset_id }, deps);
  if ("error" in content) return content;
  if (content.hash !== d.payload_hash) return { error: "A peça, o link ou o horário mudou depois da autorização. Autorize de novo." };
  return { pub, conn, content };
}

/** Job `social.publish`. Só quem leva a entrega de "approved" para "sending" chama a Meta. */
export async function runDelivery(job: Pick<Job, "payload" | "workspace_id">, db: SupabaseClient, deps: Deps = realDeps(db)) {
  const now = () => deps.now?.() ?? new Date();
  const d = await loadDelivery(db, job.workspace_id!, String(job.payload.deliveryId));
  if (!d?.publication_id) return;
  // Confirmada antes, mas a publicação não foi atualizada (queda no meio): só repara o registro local.
  if (d.state === "published") return published(db, d, d.remote_id!, d.remote_url, now());
  // Uma execução anterior parou no meio do envio: nunca reenviar.
  if (d.state === "sending") return void await move(db, d, ["sending"], { state: "uncertain", error: "O envio foi interrompido sem resposta." });
  if (d.state !== "approved") return;
  await assertNotStopped(db, d.workspace_id, "integrations");
  const first = await blocked(db, d, deps);
  if ("error" in first) return void await move(db, d, ["approved"], { state: "failed", error: first.error });
  if (!await move(db, d, ["approved"], { state: "sending", attempted_at: now().toISOString() })) return;

  // A cópia em JPEG só existe para a Meta buscar; a limpeza de arquivos soltos não olha esta pasta.
  let keep = false;
  try {
    await send(db, d, first, deps, now);
  } catch (e) {
    keep = e instanceof Retry;
    throw e;
  } finally {
    // Se a Meta ainda processa a imagem, o arquivo fica para ela buscar.
    if (first.content.jpeg && !keep) await deps.storage.remove(`${d.workspace_id}/social/${d.id}.jpg`).catch(() => {});
  }
}

/** Já com a entrega em "sending". */
async function send(db: SupabaseClient, d: Delivery, first: { pub: Pub; conn: SocialConnection; content: Content }, deps: Deps, now: () => Date) {
  const channel = first.pub.channel as ApiChannel;
  let token = "", imageUrl: string | undefined, containerId = d.container_id;
  try {
    try {
      token = await pageToken(deps.fetch, await userToken(db, first.conn), first.conn.config.pageId!);
    } catch (e) {
      // Só credencial recusada derruba a conexão; excesso de chamadas também chega como 400.
      if (e instanceof ProviderError && (e.status === 401 || e.code === 190)) {
        await db.from("connections").update({ status: "error", last_error: "A Meta recusou a autorização. Conecte de novo." })
          .eq("workspace_id", d.workspace_id).eq("id", first.conn.id).eq("status", "connected");
      }
      throw e;
    }
    const { content } = first;
    if (content.image) {
      let path = content.image.storage_path;
      if (content.jpeg) {
        path = `${d.workspace_id}/social/${d.id}.jpg`;
        await deps.storage.upload(path, content.jpeg.bytes, "image/jpeg");
      }
      imageUrl = await deps.storage.signedUrl(path);
    }
    if (channel === "instagram") {
      if (!containerId) {
        containerId = await createContainer(deps.fetch, token, d.target_id, imageUrl!, content.message);
        await record(db, d, { container_id: containerId });
      }
      let status = "";
      for (let i = 0; i < 5; i++) {
        status = await containerStatus(deps.fetch, token, containerId);
        if (status !== "IN_PROGRESS") break;
        await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(3000);
      }
      if (status === "IN_PROGRESS") {
        await move(db, d, ["sending"], { state: "approved", error: "A Meta ainda processa a imagem." });
        throw new Retry("A Meta ainda processa a imagem.");
      }
      if (status !== "FINISHED") throw new Error(`A Meta não processou a imagem (${status || "sem estado"}).`);
    }
  } catch (e) {
    if (e instanceof Retry) throw e;
    // Nada público foi criado até aqui.
    return void await move(db, d, ["sending"], { state: "failed", error: errorText(e) });
  }

  // Última conferência, imediatamente antes da chamada pública. Falha de leitura repete o job; emergência retém.
  let last: Awaited<ReturnType<typeof blocked>>;
  try {
    await assertNotStopped(db, d.workspace_id, "integrations");
    last = await blocked(db, d, deps);
  } catch (e) {
    await move(db, d, ["sending"], { state: "approved" });
    throw e;
  }
  if ("error" in last) return void await move(db, d, ["sending"], { state: "failed", error: last.error });

  // A entrega ainda é desta execução? Se outra a declarou incerta, não envia.
  if (!await move(db, d, ["sending"], { attempted_at: now().toISOString() })) return;
  let remoteId: string;
  try {
    remoteId = channel === "instagram"
      ? await publishContainer(deps.fetch, token, d.target_id, containerId!)
      : await postToPage(deps.fetch, token, d.target_id, last.content.message, imageUrl);
  } catch (e) {
    // Não lança: repetir o job poderia postar duas vezes.
    return void await move(db, d, ["sending"], definitelyRefused(e)
      ? { state: "failed", error: errorText(e) }
      : { state: "uncertain", error: errorText(e) });
  }
  // O ID primeiro; o endereço é complemento.
  await published(db, d, remoteId, null, now());
  const url = await permalink(deps.fetch, token, remoteId, channel).catch(() => null);
  if (url) {
    await record(db, d, { remote_url: url });
    await db.from("piece_publications").update({ published_url: url }).eq("workspace_id", d.workspace_id).eq("id", d.publication_id);
  }
}
class Retry extends Error {}

/** Consulta a Meta sobre um resultado incerto. Só leitura; sem achado único, continua incerto. */
export async function reconcile(db: SupabaseClient, ws: string, deliveryId: string, deps: Deps = realDeps(db)) {
  const d = await loadDelivery(db, ws, deliveryId);
  if (d?.state !== "uncertain" || !d.publication_id) return { error: "Só resultado incerto é conferido." };
  const pub = await loadPub(db, ws, d.publication_id);
  const conn = await socialConnection(db, ws);
  if (!pub || conn?.status !== "connected" || conn.id !== d.connection_id) return { error: "Reconecte a conta usada no envio." };
  const channel = pub.channel as ApiChannel;
  try {
    const content = await compose(db, ws, pub, { text: d.text_asset_id, image: d.image_asset_id }, deps);
    if ("error" in content) return { error: `${content.error} Confira direto na rede.` };
    const token = await pageToken(deps.fetch, await userToken(db, conn), conn.config.pageId!);
    const id = await findPost(deps.fetch, token, channel, d.target_id, content.message, new Date(d.attempted_at!));
    if (!id) return { error: "Não encontrei a postagem. Confira na rede antes de encerrar como não publicada." };
    await published(db, d, id, await permalink(deps.fetch, token, id, channel).catch(() => null), deps.now?.() ?? new Date());
    return { ok: true as const };
  } catch (e) {
    return { error: errorText(e) };
  }
}
