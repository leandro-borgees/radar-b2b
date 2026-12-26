"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { enqueue } from "@/lib/jobs";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { askJson } from "@/modules/ai/client";
import { asData } from "@/modules/ai/mask";
import { aiDeps } from "@/modules/ai/service";
import { requestImage } from "@/modules/studio/image";
import { requestVideo } from "@/modules/studio/video";
import { FORMATS, TEXT_KINDS, type Format, type TextKind } from "@/modules/studio/rules";
import { recordMediaReview } from "@/modules/quality/media";
import { copySchema, draftText, loadAsset, newVersion, setStatus, type Writer } from "@/modules/studio/service";
import { preflightPiece } from "@/modules/quality/piece";
import { qualitySummary } from "@/modules/quality/preflight";
import { contentReview } from "@/modules/quality/reviewer";

const EDITORS = ["owner", "commercial_manager", "media", "sales"] as const;
const APPROVERS = ["owner", "commercial_manager", "media"] as const;
const id = z.string().uuid();
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const format = (f: FormData) => (FORMATS as readonly string[]).includes(text(f, "format")) ? (text(f, "format") as Format) : null;

export async function createBrief(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const opt = id.or(z.literal("").transform(() => null));
  const parsed = z.object({
    name: z.string().min(3).max(160), objective: z.string().min(1).max(500), audience: z.string().min(1).max(300),
    channel: z.string().min(1).max(60), occasion: z.string().max(120), product_id: opt, campaign_id: opt,
  }).safeParse(Object.fromEntries(["name", "objective", "audience", "channel", "occasion", "product_id", "campaign_id"].map((k) => [k, text(form, k)])));
  if (!parsed.success) fail("/estudio", "Preencha nome (3+ letras), objetivo, público e canal.");
  const { data, error } = await supabase.from("creative_briefs")
    .insert({ ...parsed.data!, occasion: parsed.data!.occasion || null, workspace_id: workspace.id }).select("id").single();
  if (error) fail("/estudio", "Não foi possível salvar o briefing.");
  redirect(`/estudio/briefing/${data!.id}`);
}

export async function createPiece(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const briefId = id.parse(text(form, "brief_id"));
  const kind = z.enum(TEXT_KINDS).parse(text(form, "kind"));
  const back = `/estudio/briefing/${briefId}`;
  const deps = aiDeps(workspace.id, { tier: "standard", agent: "creative" });
  const write: Writer = async (system, data) => {
    const res = await askJson(deps, "studio_copy", system, asData(data), copySchema);
    return "error" in res ? res : { ...copySchema.parse(JSON.parse(res.json)), model: deps.model! };
  };
  const made = await draftText(supabase, workspace.id, briefId, kind, { format: format(form), write, provider: deps.provider ?? null, audit: adminClient() })
    .catch(() => null);
  if (!made) fail(back, "Não foi possível criar o rascunho.");
  done(`/estudio/${made!.id}`, made!.source === "ai" ? "Rascunho criado com IA." : `${made!.notice}: rascunho por regras, só com dados do catálogo.`);
}

/** Um conjunto de peças de formatos diferentes, por regras (sem custo de IA). Cada uma segue para revisão. */
export async function createSet(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const briefId = id.parse(text(form, "brief_id"));
  const back = `/estudio/briefing/${briefId}`;
  const kinds = form.getAll("kinds").map(String).filter((k): k is TextKind => (TEXT_KINDS as readonly string[]).includes(k));
  if (!kinds.length) fail(back, "Marque pelo menos um formato.");
  for (const kind of kinds) {
    const made = await draftText(supabase, workspace.id, briefId, kind).catch(() => null);
    if (!made) fail(back, "Não foi possível criar todos os rascunhos.");
  }
  done(back, `${kinds.length} rascunho(s) criados por regras, só com dados do catálogo.`);
}

export async function saveVersion(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const assetId = id.parse(text(form, "id"));
  const body = text(form, "body");
  if (!body || body.length > 8000) fail(`/estudio/${assetId}`, "Texto vazio ou longo demais.");
  const made = await newVersion(supabase, workspace.id, assetId, body).catch(() => null);
  if (!made) fail(`/estudio/${assetId}`, "Não foi possível salvar a versão.");
  done(`/estudio/${made!.id}`, made!.flags.length ? "Nova versão salva com alertas para corrigir." : "Nova versão salva.");
}

export async function changeStatus(form: FormData) {
  const to = z.enum(["in_review", "approved", "rejected"]).parse(text(form, "to"));
  const { supabase, workspace, user } = await requireContext(to === "in_review" ? EDITORS : APPROVERS);
  const assetId = id.parse(text(form, "id"));
  if (to === "approved" && form.get("checked") !== "on") fail(`/estudio/${assetId}`, "Confirme a conferência de marca, direitos e chamada para ação.");
  // Fiscal antes de ir para revisão: os avisos aparecem para quem vai aprovar.
  let note = "";
  if (to === "in_review") {
    const asset = await loadAsset(supabase, workspace.id, assetId);
    if (asset) {
      const quality = await preflightPiece(adminClient(), workspace.id, asset, contentReview(workspace.id));
      if (!quality.allowed) fail(`/estudio/${assetId}`, quality.reason);
      note = qualitySummary(quality);
    }
  }
  const res = await setStatus(supabase, workspace.id, assetId, to);
  if ("error" in res) fail(`/estudio/${assetId}`, res.error!);
  // Imagem e vídeo: os itens marcados na aprovação viram a revisão humana do arquivo.
  if (to === "approved" && form.getAll("media").length) {
    const approved = await loadAsset(supabase, workspace.id, assetId);
    if (approved) await recordMediaReview(adminClient(), workspace.id, approved, user.id, form.getAll("media").map(String));
  }
  done(`/estudio/${assetId}`, `${{ in_review: "Enviado para revisão.", approved: "Aprovado.", rejected: "Recusado." }[to]} ${note}`.trim());
}

export async function reviewMedia(form: FormData) {
  const { supabase, workspace, user } = await requireContext(APPROVERS);
  const assetId = id.parse(text(form, "id"));
  const asset = await loadAsset(supabase, workspace.id, assetId);
  if (!asset) fail("/estudio", "Peça não encontrada.");
  const res = await recordMediaReview(adminClient(), workspace.id, asset!, user.id, form.getAll("media").map(String));
  if ("error" in res) fail(`/estudio/${assetId}`, res.error!);
  done(`/estudio/${assetId}`, "Revisão do arquivo registrada.");
}

export async function askImage(form: FormData) {
  const { workspace } = await requireContext(APPROVERS);
  const briefId = id.parse(text(form, "brief_id"));
  const back = `/estudio/briefing/${briefId}`;
  if (form.get("cost") !== "on") fail(back, "Confirme que a geração é cobrada pelo provedor.");
  const res = await requestImage(adminClient(), workspace.id, briefId, format(form) ?? "1:1", process.env);
  if ("error" in res) fail(back, res.error!);
  done(back, "Pedido criado. O proprietário precisa aprovar na Central de comando.");
}

export async function runImage(form: FormData) {
  const { workspace } = await requireContext(APPROVERS);
  const briefId = id.parse(text(form, "brief_id"));
  const approvalId = id.parse(text(form, "approval_id"));
  const back = `/estudio/briefing/${briefId}`;
  const db = adminClient();
  const { data } = await db.from("approvals").select("id").eq("workspace_id", workspace.id).eq("id", approvalId)
    .eq("status", "approved").eq("action_kind", "media.generate").maybeSingle();
  if (!data) fail(back, "Aprovação não encontrada ou já usada.");
  await enqueue(db, { workspaceId: workspace.id, kind: "studio.image", payload: { approvalId, briefId },
    dedupeKey: `studio.image:${approvalId}:${today(workspace.timezone)}` });
  done(back, "Na fila. A imagem aparece aqui quando o processamento terminar.");
}

export async function askVideo(form: FormData) {
  const { workspace } = await requireContext(APPROVERS);
  const briefId = id.parse(text(form, "brief_id"));
  const back = `/estudio/briefing/${briefId}`;
  if (form.get("cost") !== "on") fail(back, "Confirme que a geração é cobrada pelo provedor.");
  const res = await requestVideo(adminClient(), workspace.id, briefId, {
    format: text(form, "format"), duration: Number(text(form, "duration")), usePhoto: form.get("photo") === "on",
  }, process.env);
  if ("error" in res) fail(back, res.error!);
  done(back, "Pedido criado. O proprietário precisa aprovar na Central de comando.");
}

/** Também serve para "verificar de novo": o job só consulta quando o pedido já foi enviado. */
export async function runVideo(form: FormData) {
  const { workspace } = await requireContext(APPROVERS);
  const briefId = id.parse(text(form, "brief_id"));
  const approvalId = id.parse(text(form, "approval_id"));
  const back = `/estudio/briefing/${briefId}`;
  const db = adminClient();
  const { data } = await db.from("approvals").select("id").eq("workspace_id", workspace.id).eq("id", approvalId)
    .in("status", ["approved", "used"]).eq("action_kind", "media.generate").maybeSingle();
  if (!data) fail(back, "Aprovação não encontrada.");
  await enqueue(db, { workspaceId: workspace.id, kind: "studio.video", payload: { approvalId, briefId },
    dedupeKey: `studio.video:${approvalId}:${Math.floor(Date.now() / 60_000)}` });
  done(back, "Na fila. O andamento aparece nesta página.");
}
