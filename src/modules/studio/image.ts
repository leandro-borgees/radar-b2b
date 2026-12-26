/**
 * Imagens pela Image API da OpenAI (POST /v1/images/generations, resposta em data[0].b64_json),
 * conferida na documentação oficial. Chamada paga: exige ALLOW_LIVE_MEDIA, aprovação consumida e cabe
 * no limite diário.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Job } from "@/lib/jobs";
import { consumeApproval, requestApproval, type ApprovalInput } from "@/modules/agents/approvals";
import { EXT, MB, sniff, storagePath } from "@/modules/sales/files";
import { reserveMedia } from "./media-quota";
import { FORMATS, verify, describeFindings, type Facts, type Format } from "./rules";
import { loadBrief, loadFacts } from "./service";
import { brandColors, brandReferences, loadBrand } from "@/modules/marketing/brand";
import { assertNotStopped, emergencyReason } from "@/modules/maintenance/emergency";

type Env = Record<string, string | undefined>;
const CUSTOM_SIZES: Record<Format, string> = { "1:1": "1024x1024", "4:5": "1024x1280", "9:16": "1008x1792", "16:9": "1792x1008" };
/** Tamanhos WxH livres só nos modelos que os aceitam; nos demais, só o quadrado padrão. */
export const sizeFor = (model: string, format: Format) =>
  /sunburst|flare|^gpt-image-2($|-)/.test(model) ? CUSTOM_SIZES[format] : format === "1:1" ? "1024x1024" : null;

export function imageConfig(env: Env) {
  const missing = [
    !env.OPENAI_API_KEY && "OPENAI_API_KEY", !env.OPENAI_IMAGE_MODEL && "OPENAI_IMAGE_MODEL",
    env.ALLOW_LIVE_MEDIA !== "true" && "ALLOW_LIVE_MEDIA=true",
  ].filter((m): m is string => Boolean(m));
  const raw = Number(env.STUDIO_IMAGE_DAILY_LIMIT ?? 5), month = Number(env.STUDIO_IMAGE_MONTHLY_LIMIT ?? 60);
  return {
    ready: !missing.length, missing, apiKey: env.OPENAI_API_KEY ?? "", model: env.OPENAI_IMAGE_MODEL ?? "",
    dailyLimit: Number.isInteger(raw) && raw >= 0 ? raw : 5,
    monthlyLimit: Number.isInteger(month) && month >= 0 ? month : 60,
  };
}

export const imagePrompt = (facts: Facts, occasion: string | null) => [
  `Imagem publicitária original de um brinde corporativo: ${facts.name}.`,
  facts.material && `Material: ${facts.material}.`,
  facts.variants.length && `Variações: ${facts.variants.join(", ")}.`,
  occasion && `Clima da ocasião: ${occasion}.`,
  "Fundo limpo, luz de estúdio. Sem texto, sem logotipos, sem marcas de terceiros, sem pessoas identificáveis.",
].filter(Boolean).join("\n");

const contentSchema = z.object({
  briefId: z.string().uuid(), format: z.enum(FORMATS), size: z.string(), model: z.string(), prompt: z.string().min(1).max(4000),
});
export type ImageContent = z.infer<typeof contentSchema>;
export const approvalInput = (c: ImageContent): ApprovalInput =>
  ({ actionKind: "media.generate", subject: `studio.image:${c.briefId}:${c.format}`, content: c });

/** Pede a aprovação do proprietário com o conteúdo exato que será enviado. Exige service_role. */
export async function requestImage(db: SupabaseClient, ws: string, briefId: string, format: Format, env: Env) {
  const cfg = imageConfig(env);
  if (!cfg.ready) return { error: `Configuração pendente: ${cfg.missing.join(", ")}.` };
  const size = sizeFor(cfg.model, format);
  if (!size) return { error: `O modelo ${cfg.model} só está liberado aqui para 1:1.` };
  const brief = await loadBrief(db, ws, briefId);
  if (!brief) return { error: "Briefing não encontrado." };
  const facts = await loadFacts(db, ws, brief.product_id);
  if (!facts) return { error: "Escolha um produto no briefing para gerar imagem." };
  const { brand } = await loadBrand(db, ws);
  const checked = [imagePrompt(facts, brief.occasion), brandReferences(brand)].filter(Boolean).join("\n");
  // Cores entram depois da conferência: são códigos, não afirmações.
  const prompt = [checked.slice(0, 3600), brandColors(brand)].filter(Boolean).join("\n");
  const flags = verify(checked, facts);
  if (flags.length) return { error: `Pedido com afirmação sem base: ${describeFindings(flags)}.` };
  const content: ImageContent = { briefId, format, size, model: cfg.model, prompt };
  // Pedido pago anterior sem peça registrada (falha incerta ou em andamento): avisar quem aprova.
  const used = await db.from("approvals").select("id").eq("workspace_id", ws).eq("action_kind", "media.generate")
    .eq("subject", approvalInput(content).subject).eq("status", "used");
  const made = await db.from("creative_assets").select("refs").eq("workspace_id", ws).eq("brief_id", briefId).eq("kind", "image");
  if (used.error || made.error) throw new Error((used.error ?? made.error)!.message);
  const done = new Set((made.data as { refs: { approvalId?: string } }[]).map((a) => a.refs.approvalId));
  const uncertain = (used.data as { id: string }[]).some((a) => !done.has(a.id));
  const id = await requestApproval(db, ws, {
    ...approvalInput(content),
    title: `${uncertain ? "[conferir uso anterior no provedor] " : ""}Gerar imagem paga (${format}) — ${brief.name}`.slice(0, 160),
  });
  return { id };
}

/** Recusa definitiva do provedor: nada foi gerado nem cobrado. */
export class ImageRefused extends Error {}
export type Generated = { bytes: Uint8Array; usage: unknown; costMicros?: number | null };

/** Só o valor em dólar que o próprio provedor devolver; nada é estimado a partir de tokens. */
const reportedCost = (body: { cost_usd?: unknown; usage?: unknown }) => {
  const usage = body.usage as { cost_usd?: unknown; cost?: unknown } | null | undefined;
  const usd = [usage?.cost_usd, usage?.cost, body.cost_usd].find((v): v is number => typeof v === "number" && v >= 0);
  return usd === undefined ? null : Math.round(usd * 1_000_000);
};
export async function generateImage(apiKey: string, c: ImageContent, fetcher: typeof fetch = fetch): Promise<Generated> {
  const res = await fetcher("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: c.model, prompt: c.prompt, size: c.size, n: 1, output_format: "png" }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) {
    const message = `Provedor de imagem respondeu HTTP ${res.status}`;
    if (res.status >= 400 && res.status < 500 && res.status !== 408) throw new ImageRefused(message);
    throw new Error(message);
  }
  const body = await res.json() as { data?: { b64_json?: string }[]; usage?: unknown };
  const b64 = body.data?.[0]?.b64_json;
  if (!b64) throw new Error("Provedor não devolveu imagem");
  return { bytes: Uint8Array.from(Buffer.from(b64, "base64")), usage: body.usage ?? null, costMicros: reportedCost(body) };
}

export type ImageDeps = {
  env: Env; generate: (apiKey: string, c: ImageContent) => Promise<Generated>;
  upload: (path: string, bytes: Uint8Array) => Promise<{ error: { message: string } | null }>;
};

/**
 * Job `studio.image`. Falha antes de consumir a aprovação pode repetir; depois de consumida, nunca
 * repete a chamada paga: marca o job como falho e exige nova aprovação.
 */
export async function runImageJob(db: SupabaseClient, job: Job, deps: ImageDeps) {
  const ws = job.workspace_id!;
  const approvalId = z.string().uuid().parse(job.payload.approvalId);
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
  const existing = await db.from("creative_assets").select("refs").eq("workspace_id", ws).eq("brief_id", c.briefId).eq("kind", "image");
  if (existing.error) throw new Error(existing.error.message);
  if ((existing.data as { refs: { approvalId?: string } }[]).some((a) => a.refs.approvalId === approvalId)) return;
  if (approval.data!.status === "used") return giveUp("Resultado desconhecido: confira o uso no provedor antes de pedir nova aprovação.");
  if (approval.data!.status !== "approved") return giveUp("Sem aprovação válida (pendente, recusada ou vencida).");
  const cfg = imageConfig(deps.env);
  if (!cfg.ready) return giveUp(`Configuração pendente: ${cfg.missing.join(", ")}.`);
  if (cfg.dailyLimit === 0) return giveUp("Geração de imagens desligada (limite diário zero).");
  await assertNotStopped(db, ws, "media");
  const slot = await reserveMedia(db, ws, "image", { daily: cfg.dailyLimit, monthly: cfg.monthlyLimit });
  if ("error" in slot) return giveUp(slot.error);
  if (!await consumeApproval(db, ws, approvalId, approvalInput(c))) {
    await slot.release();
    return giveUp("Sem aprovação válida (pendente, recusada ou vencida).");
  }
  const stopped = await emergencyReason(db, ws, "media");
  if (stopped) {
    await slot.release();
    return giveUp(`${stopped} Peça nova aprovação.`);
  }

  try {
    const brief = await loadBrief(db, ws, c.briefId);
    if (!brief) {
      await slot.release();
      return await giveUp("Briefing removido.");
    }
    const image = await deps.generate(cfg.apiKey, c);
    const mime = sniff(image.bytes);
    if (mime !== "image/png") return await giveUp("O provedor devolveu um arquivo que não é PNG.");
    if (image.bytes.length > 25 * MB) return await giveUp("Imagem gerada acima do limite de 25 MB do armazenamento.");
    const path = storagePath(ws, "studio", c.briefId, mime);
    let upload = await deps.upload(path, image.bytes);
    // Imagem já paga: insiste no armazenamento antes de desistir.
    for (let i = 0; upload.error && i < 2; i++) upload = await deps.upload(path, image.bytes);
    if (upload.error) return await giveUp(`Imagem gerada, mas não armazenada (${EXT[mime]}): ${upload.error.message}`);
    const { error } = await db.from("creative_assets").insert({
      workspace_id: ws, brief_id: c.briefId, kind: "image", format: c.format, storage_path: path, source: "ai",
      is_simulation: true, prompt: c.prompt, provider: "openai", model: c.model, cost_micros: image.costMicros ?? null,
      refs: { productId: brief.product_id, approvalId, size: c.size, usage: image.usage },
      license_note: "Ilustração gerada por IA (não é foto do produto). Sujeita aos termos do provedor; revisar direitos antes de publicar.",
    });
    if (error) return await giveUp(`Imagem armazenada em ${path}, mas não registrada: ${error.message}`);
  } catch (e) {
    if (e instanceof ImageRefused) await slot.release();
    await giveUp(`${(e as Error).message}. A chamada não é repetida automaticamente.`);
  }
}
