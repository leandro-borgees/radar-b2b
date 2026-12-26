/**
 * Vídeo pela API oficial da Runway (POST /v1/text_to_video ou /v1/image_to_video e GET /v1/tasks/{id},
 * conferidos em docs.dev.runwayml.com em 26/12/2026). Não há callback: o job consulta até terminar.
 * Desligado sem VIDEO_PROVIDER=runway, chave e ALLOW_LIVE_MEDIA; chamada paga só com aprovação consumida.
 */
import { brandColors, loadBrand } from "@/modules/marketing/brand";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { enqueue, type Job } from "@/lib/jobs";
import { consumeApproval, requestApproval, type ApprovalInput } from "@/modules/agents/approvals";
import { checkUrl } from "@/modules/radar/net";
import { reserveMedia } from "./media-quota";
import { describeFindings, verify, type Facts } from "./rules";
import { loadBrief, loadFacts } from "./service";
import { assertNotStopped, emergencyReason } from "@/modules/maintenance/emergency";

type Env = Record<string, string | undefined>;
export const VIDEO_BUCKET = "private-files";
/** Só o modelo cujo formato de pedido foi conferido. */
export const VIDEO_MODEL = "gen4.5";
const CREDITS_PER_SECOND = 12;
/** US$ 0,01 por crédito (tabela oficial), em micros de dólar. */
const MICROS_PER_CREDIT = 10_000;
/** Limite de arquivo do bucket `private-files` (migração 0003). */
const MAX_BYTES = 25 * 1024 * 1024;
const IN_FLIGHT_MS = 24 * 3600_000;
const POLL_MS = 20_000;
const POLL_WINDOW_MS = 2 * 3600_000;
const SUBMIT_GRACE_MS = 5 * 60_000;

export const VIDEO_DURATIONS = [5, 8, 10] as const;
const TEXT_RATIOS: Record<string, string> = { "16:9": "1280:720", "9:16": "720:1280" };
const IMAGE_RATIOS: Record<string, string> = { ...TEXT_RATIOS, "1:1": "960:960" };
export const VIDEO_FORMATS = ["9:16", "16:9", "1:1"] as const;

export function videoConfig(env: Env) {
  const missing = [
    env.VIDEO_PROVIDER !== "runway" && "VIDEO_PROVIDER=runway", !env.RUNWAYML_API_SECRET && "RUNWAYML_API_SECRET",
    env.ALLOW_LIVE_MEDIA !== "true" && "ALLOW_LIVE_MEDIA=true",
  ].filter((m): m is string => Boolean(m));
  const raw = Number(env.STUDIO_VIDEO_DAILY_LIMIT ?? 2), month = Number(env.STUDIO_VIDEO_MONTHLY_LIMIT ?? 20);
  return {
    ready: !missing.length, missing, apiKey: env.RUNWAYML_API_SECRET ?? "",
    dailyLimit: Number.isInteger(raw) && raw >= 0 ? raw : 2,
    monthlyLimit: Number.isInteger(month) && month >= 0 ? month : 20,
  };
}
export const estimatedUsd = (duration: number) => (duration * CREDITS_PER_SECOND * MICROS_PER_CREDIT) / 1e6;

/** Null = pode guardar MP4. Conferido antes de gastar. */
export async function bucketProblem(db: SupabaseClient): Promise<string | null> {
  const { data, error } = await db.storage.getBucket(VIDEO_BUCKET);
  if (error || !data) return "Não foi possível conferir o armazenamento de vídeo.";
  const types = data.allowed_mime_types;
  return !types?.length || types.includes("video/mp4") || types.includes("video/*") ? null
    : `O armazenamento "${VIDEO_BUCKET}" não aceita video/mp4. Libere o tipo nas configurações do bucket no Supabase (ou aplique a migração 0025).`;
}

const contentSchema = z.object({
  briefId: z.string().uuid(), format: z.enum(VIDEO_FORMATS), duration: z.number().int().min(2).max(10),
  model: z.literal(VIDEO_MODEL), prompt: z.string().min(1).max(1000), referenceUrl: z.string().url().nullable(),
});
export type VideoContent = z.infer<typeof contentSchema>;
export const videoApproval = (c: VideoContent): ApprovalInput =>
  ({ actionKind: "media.generate", subject: `studio.video:${c.briefId}:${c.format}`, content: c });

const videoPrompt = (facts: Facts, occasion: string | null, withPhoto: boolean) => [
  `Vídeo publicitário curto de um brinde corporativo: ${facts.name}.`,
  facts.material && `Material: ${facts.material}.`,
  occasion && `Clima da ocasião: ${occasion}.`,
  withPhoto && "Mantenha o produto igual ao da foto de referência.",
  "Câmera lenta e suave, fundo limpo, luz de estúdio. Sem texto, sem logotipos, sem marcas de terceiros, sem pessoas identificáveis.",
].filter(Boolean).join("\n").slice(0, 1000);

/** Pede a aprovação do proprietário com o conteúdo exato que será enviado. Exige service_role. */
export async function requestVideo(db: SupabaseClient, ws: string, briefId: string,
  opts: { format: string; duration: number; usePhoto: boolean }, env: Env) {
  const cfg = videoConfig(env);
  if (!cfg.ready) return { error: `Configuração pendente: ${cfg.missing.join(", ")}.` };
  const storage = await bucketProblem(db);
  if (storage) return { error: storage };
  const brief = await loadBrief(db, ws, briefId);
  if (!brief) return { error: "Briefing não encontrado." };
  const facts = await loadFacts(db, ws, brief.product_id);
  if (!facts) return { error: "Escolha um produto no briefing para gerar vídeo." };
  let referenceUrl: string | null = null;
  if (opts.usePhoto) {
    const { data, error } = await db.from("products").select("photos").eq("workspace_id", ws).eq("id", facts.productId).maybeSingle();
    if (error) throw new Error(error.message);
    const path = (data?.photos as string[] | null)?.[0];
    if (!path) return { error: "O produto não tem foto cadastrada para usar como referência." };
    referenceUrl = `${env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/catalog/${path}`;
  }
  if (!(referenceUrl ? IMAGE_RATIOS : TEXT_RATIOS)[opts.format]) return { error: "Formato 1:1 só com foto de referência." };
  const parsed = contentSchema.safeParse({
    briefId, format: opts.format, duration: opts.duration, model: VIDEO_MODEL,
    prompt: videoPrompt(facts, brief.occasion, Boolean(referenceUrl)), referenceUrl,
  });
  if (!parsed.success) return { error: "Formato ou duração inválidos." };
  const flags = verify(parsed.data.prompt.replace(/Câmera lenta[\s\S]*$/, ""), facts);
  if (flags.length) return { error: `Pedido com afirmação sem base: ${describeFindings(flags)}.` };
  // Cores entram depois da conferência: são códigos, não afirmações.
  const colors = brandColors((await loadBrand(db, ws)).brand);
  if (colors) parsed.data.prompt = `${parsed.data.prompt.slice(0, 999 - colors.length)}\n${colors}`;
  const previous = await db.from("creative_assets").select("format,created_at,refs").eq("workspace_id", ws)
    .eq("brief_id", briefId).eq("kind", "video");
  if (previous.error) throw new Error(previous.error.message);
  const states = (previous.data as { format: string; created_at: string; refs: { video?: VideoState } }[])
    .filter((a) => a.format === opts.format);
  if (states.some((a) => ["submitting", "running"].includes(a.refs.video?.state ?? "") &&
    Date.now() - Date.parse(a.created_at) < IN_FLIGHT_MS)) {
    return { error: "Já há um vídeo deste formato em geração. Use \"Verificar de novo\"." };
  }
  const uncertain = states.some((a) => a.refs.video?.state === "unknown");
  const id = await requestApproval(db, ws, {
    ...videoApproval(parsed.data),
    title: `${uncertain ? "[conferir uso anterior no provedor] " : ""}Gerar vídeo pago (${opts.format}, ${opts.duration}s, até US$ ${estimatedUsd(opts.duration).toFixed(2)}) — ${brief.name}`.slice(0, 160),
  });
  return { id };
}

export class VideoRefused extends Error {}
export type VideoTask = { status: string; output?: string[]; failure?: string; cost?: { credits?: number } };

async function runway<T>(apiKey: string, path: string, f: typeof fetch, body?: unknown): Promise<T> {
  const res = await f(`https://api.dev.runwayml.com/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`, "X-Runway-Version": "2024-11-06",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const message = `Provedor de vídeo respondeu HTTP ${res.status}`;
    if (res.status >= 400 && res.status < 500 && res.status !== 408) throw new VideoRefused(message);
    throw new Error(message);
  }
  return await res.json() as T;
}

export async function createVideoTask(apiKey: string, c: VideoContent, f: typeof fetch = fetch) {
  const r = await runway<{ id?: string }>(apiKey, c.referenceUrl ? "image_to_video" : "text_to_video", f, {
    model: c.model, promptText: c.prompt, duration: c.duration,
    ratio: (c.referenceUrl ? IMAGE_RATIOS : TEXT_RATIOS)[c.format],
    ...(c.referenceUrl ? { promptImage: [{ uri: c.referenceUrl, position: "first" }] } : {}),
  });
  if (!r.id) throw new Error("Provedor não devolveu o ID da tarefa");
  return r.id;
}
export const getVideoTask = (apiKey: string, taskId: string, f: typeof fetch = fetch) =>
  runway<VideoTask>(apiKey, `tasks/${encodeURIComponent(taskId)}`, f);

/** A URL do provedor expira; sem cabeçalho de autorização. */
export async function downloadVideo(url: string, f: typeof fetch = fetch) {
  if (!url.startsWith("https://")) throw new Error("Endereço de download inválido");
  checkUrl(url); // recusa endereço local, IP privado, credenciais e porta fora do padrão
  // Sem redirecionamento: o destino não seria conferido.
  const res = await f(url, { redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Download do vídeo respondeu HTTP ${res.status}`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) throw new Error("Vídeo grande demais");
  // Lido em partes: sem content-length o limite ainda vale antes de encher a memória.
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array> ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("Vídeo grande demais");
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(Buffer.concat(chunks));
  if (String.fromCharCode(...bytes.subarray(4, 8)) !== "ftyp") throw new Error("O arquivo baixado não é um MP4 aceito");
  return bytes;
}

export type VideoState = {
  state: "submitting" | "running" | "done" | "failed" | "unknown";
  taskId?: string; message?: string; credits?: number; estimatedCredits: number;
};
export type VideoDeps = {
  env: Env; bucketProblem: () => Promise<string | null>;
  create: (apiKey: string, c: VideoContent) => Promise<string>;
  task: (apiKey: string, taskId: string) => Promise<VideoTask>;
  download: (url: string) => Promise<Uint8Array>;
  upload: (path: string, bytes: Uint8Array) => Promise<{ error: { message: string } | null }>;
  now?: () => Date;
};
type Row = { id: string; brief_id: string; created_at: string; refs: { approvalId: string; video: VideoState } & Record<string, unknown> };

/**
 * Job `studio.video`. A peça é criada antes do pedido pago e guarda o ID da tarefa: repetir o job
 * só consulta, baixa e armazena; o pedido pago nunca é reenviado.
 */
export async function runVideoJob(db: SupabaseClient, job: Job, deps: VideoDeps) {
  const ws = job.workspace_id!;
  const approvalId = z.string().uuid().parse(job.payload.approvalId);
  const now = deps.now?.() ?? new Date();
  const giveUp = async (message: string) => {
    const { error } = await db.from("jobs").update({ status: "failed", last_error: message }).eq("id", job.id);
    if (error) throw new Error(error.message);
  };
  const approval = await db.from("approvals").select("content,status").eq("workspace_id", ws).eq("id", approvalId)
    .eq("action_kind", "media.generate").maybeSingle();
  if (approval.error) throw new Error(approval.error.message);
  const content = contentSchema.safeParse(approval.data?.content);
  if (!content.success) return giveUp("Aprovação não encontrada.");
  const c = content.data;
  const cfg = videoConfig(deps.env);

  const assets = await db.from("creative_assets").select("id,brief_id,created_at,refs").eq("workspace_id", ws)
    .eq("brief_id", c.briefId).eq("kind", "video");
  if (assets.error) throw new Error(assets.error.message);
  const row = (assets.data as Row[]).find((a) => a.refs.approvalId === approvalId);

  const save = async (asset: Row, video: VideoState, patch: Record<string, unknown> = {}) => {
    asset.refs = { ...asset.refs, video };
    const { error } = await db.from("creative_assets").update({ ...patch, refs: asset.refs }).eq("workspace_id", ws).eq("id", asset.id);
    if (error) throw new Error(`Vídeo (tarefa ${video.taskId ?? "desconhecida"}) não registrado: ${error.message}`);
  };
  const again = () => {
    const poll = Number(job.payload.poll ?? 0) + 1;
    return enqueue(db, { workspaceId: ws, kind: "studio.video", payload: { ...job.payload, poll },
      dedupeKey: `studio.video:${approvalId}:${job.id}:${poll}`, runAt: new Date(now.getTime() + POLL_MS) });
  };

  const follow = async (asset: Row) => {
    const video = asset.refs.video;
    if (video.state === "done") return;
    if (video.state === "failed" || video.state === "unknown") return giveUp(video.message ?? "Geração encerrada sem vídeo.");
    if (!video.taskId) {
      if (now.getTime() - Date.parse(asset.created_at) < SUBMIT_GRACE_MS) return again();
      const message = "Resultado desconhecido: confira o uso no provedor antes de pedir nova aprovação.";
      await save(asset, { ...video, state: "unknown", message });
      return giveUp(message);
    }
    if (!cfg.apiKey) return giveUp("Configuração pendente: RUNWAYML_API_SECRET.");
    const task = await deps.task(cfg.apiKey, video.taskId);
    if (task.status === "FAILED" || task.status === "CANCELLED") {
      const message = `O provedor não gerou o vídeo: ${(task.failure ?? task.status).slice(0, 300)}`;
      await save(asset, { ...video, state: "failed", message, credits: task.cost?.credits });
      return giveUp(message);
    }
    if (task.status !== "SUCCEEDED") {
      if (now.getTime() - Date.parse(asset.created_at) < POLL_WINDOW_MS) return again();
      return giveUp("O provedor ainda não terminou. Use \"Verificar de novo\" mais tarde; nada será cobrado outra vez.");
    }
    if (!task.output?.[0]) return giveUp("O provedor concluiu sem devolver arquivo.");
    // Falha de download ou de armazenamento lança: o worker repete sem novo pedido pago.
    const bytes = await deps.download(task.output[0]);
    const path = `${ws}/studio/${asset.brief_id}/${asset.id}.mp4`;
    const upload = await deps.upload(path, bytes);
    if (upload.error) throw new Error(`Vídeo gerado, mas não armazenado: ${upload.error.message}`);
    const credits = task.cost?.credits;
    await save(asset, { ...video, state: "done", credits }, {
      storage_path: path, cost_micros: credits == null ? null : credits * MICROS_PER_CREDIT,
    });
  };

  if (row) return follow(row);

  if (approval.data!.status === "used") return giveUp("Resultado desconhecido: confira o uso no provedor antes de pedir nova aprovação.");
  if (approval.data!.status !== "approved") return giveUp("Sem aprovação válida (pendente, recusada ou vencida).");
  if (!cfg.ready) return giveUp(`Configuração pendente: ${cfg.missing.join(", ")}.`);
  if (cfg.dailyLimit === 0) return giveUp("Geração de vídeos desligada (limite diário zero).");
  const storage = await deps.bucketProblem();
  if (storage) return giveUp(storage);
  const brief = await loadBrief(db, ws, c.briefId);
  if (!brief) return giveUp("Briefing removido.");
  await assertNotStopped(db, ws, "media");
  const slot = await reserveMedia(db, ws, "video", { daily: cfg.dailyLimit, monthly: cfg.monthlyLimit }, now);
  if ("error" in slot) return giveUp(slot.error);
  if (!await consumeApproval(db, ws, approvalId, videoApproval(c))) {
    await slot.release();
    return giveUp("Sem aprovação válida (pendente, recusada ou vencida).");
  }

  const video: VideoState = { state: "submitting", estimatedCredits: c.duration * CREDITS_PER_SECOND };
  const refs = { productId: brief.product_id, approvalId, duration: c.duration, referenceUrl: c.referenceUrl, video };
  const inserted = await db.from("creative_assets").insert({
    workspace_id: ws, brief_id: c.briefId, kind: "video", format: c.format, source: "ai", is_simulation: true,
    prompt: c.prompt, provider: "runway", model: c.model, cost_micros: null, refs,
    license_note: "Vídeo gerado por IA (não é filmagem do produto). Sujeito aos termos do provedor; revisar direitos antes de publicar.",
  }).select("id,brief_id,created_at,refs").single();
  if (inserted.error) await slot.release();
  if (inserted.error) return giveUp(`Nada foi enviado ao provedor: ${inserted.error.message}. Peça nova aprovação.`);
  const asset = inserted.data as Row;

  const stopped = await emergencyReason(db, ws, "media");
  if (stopped) {
    await slot.release();
    await save(asset, { ...video, state: "failed", message: stopped });
    return giveUp(`${stopped} Peça nova aprovação.`);
  }

  let taskId: string;
  try {
    taskId = await deps.create(cfg.apiKey, c);
  } catch (e) {
    const refused = e instanceof VideoRefused;
    if (refused) await slot.release();
    const message = `${(e as Error).message}. ${refused ? "Nada foi gerado." : "Confira o uso no provedor."} O pedido não é repetido automaticamente.`;
    await save(asset, { ...video, state: refused ? "failed" : "unknown", message });
    return giveUp(message);
  }
  await save(asset, { ...video, state: "running", taskId });
  return again();
}
