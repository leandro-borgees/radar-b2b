import type { SupabaseClient } from "@supabase/supabase-js";
import { flag } from "@/lib/env";
import { getConnection, googleAuth, metaToken } from "./connections";
import { providerAdapter, type AdAdapter } from "./adapter";
import { expectedContent, postCheck, preflightAd, reportDivergence, type PostCheck } from "./check";
import { publishBlockers, type CampaignRow } from "./gate";
import { imageBytes, pieceBlockers, storageDownload, type Download } from "./studio-piece";
import { qualitySummary, type Reviewer } from "@/modules/quality/preflight";
import { guardedFetch } from "@/modules/maintenance/emergency";
import { campaignOperations, mutate } from "./google";
import { publishInstagram, type Progress } from "./meta";
import { googleSpecSchema, instagramSpecSchema, specHash, validateCampaign } from "./spec";

/**
 * Publicação por ação explícita. `db` é o cliente do usuário (histórico com
 * autor); `admin` faz o que o gatilho reserva ao servidor. Cria sempre pausado.
 */
export async function publishCampaign(db: SupabaseClient, admin: SupabaseClient, workspaceId: string, id: string,
  opts: { review?: Reviewer; adapter?: AdAdapter; download?: Download } = {}):
  Promise<{ ok: boolean; message: string }> {
  const { data, error } = await db.from("campaigns").select("*").eq("workspace_id", workspaceId).eq("id", id).single();
  if (error) throw new Error(error.message);
  const c = data as CampaignRow;
  const conn = c.connection_id ? await getConnection(admin, workspaceId, c.connection_id) : null;
  const provider = c.channel === "google_search" ? "google_ads" : "instagram_ads";
  const { data: approver } = c.approved_by
    ? await admin.from("memberships").select("role").eq("workspace_id", workspaceId).eq("user_id", c.approved_by)
      .is("revoked_at", null).maybeSingle()
    : { data: null };
  const blockers = publishBlockers(c, {
    liveAds: flag("ALLOW_LIVE_ADS"), connectionStatus: conn?.provider === provider ? conn.status : null,
    approverIsOwner: approver?.role === "owner",
  });
  blockers.push(...await pieceBlockers(admin, workspaceId, c.spec));
  const studioImage = c.channel === "instagram" ? instagramSpecSchema.safeParse(c.spec).data?.studioImage : undefined;
  let image: Uint8Array | undefined;
  if (studioImage && !blockers.length) {
    try {
      image = await imageBytes(admin, workspaceId, studioImage, opts.download ?? storageDownload(admin));
    } catch (e) {
      blockers.push(e instanceof Error ? e.message : String(e));
    }
  }
  // A IA só é chamada quando nada mais impede a publicação.
  let notes = "";
  if (!validateCampaign(c).length) {
    const quality = await preflightAd(admin, workspaceId, c, blockers.length ? undefined : opts.review);
    if (!quality.allowed) blockers.push(quality.reason);
    notes = qualitySummary(quality);
  }
  const log = async (change: Record<string, unknown>) => {
    const { error: e } = await db.from("campaign_changes").insert({ workspace_id: workspaceId, campaign_id: id, change });
    if (e) throw new Error(e.message);
  };
  if (blockers.length || !conn) {
    await log({ type: "simulation", blockers });
    return { ok: false, message: `SIMULAÇÃO: nada foi enviado. ${blockers.join(" ")}` };
  }

  const hash = specHash(c);
  const claim = await admin.from("campaigns").update({ status: "publishing", last_error: null })
    .eq("workspace_id", workspaceId).eq("id", id).eq("status", c.status).eq("approved_hash", hash)
    .is("external_id", null).select("id");
  if (claim.error) throw new Error(claim.error.message);
  if (!claim.data?.length) return { ok: false, message: "Outra ação alterou a campanha. Recarregue." };

  const save = async (patch: Record<string, unknown>) => {
    const { error: e } = await admin.from("campaigns").update(patch).eq("workspace_id", workspaceId).eq("id", id);
    if (e) throw new Error(e.message);
  };
  const previous = c.effective_config?.partial as Progress | undefined;
  let partial: Progress = previous?.hash === hash ? previous : { hash };
  try {
    let externalId: string;
    let effective: Record<string, unknown>;
    // Confere a pausa de emergência antes de cada escrita no provedor.
    const remote = guardedFetch(admin, workspaceId);
    if (c.channel === "google_search") {
      const auth = await googleAuth(admin, conn);
      const ops = campaignOperations(conn.external_account_id, c.name, Number(c.daily_budget_cents), googleSpecSchema.parse(c.spec));
      await mutate(remote, auth, conn.external_account_id, ops, true);
      const res = await mutate(remote, auth, conn.external_account_id, ops, false);
      const names = (res.mutateOperationResponses ?? []).map((r) => Object.values(r)[0]?.resourceName ?? "");
      externalId = names.find((n) => n.includes("/campaigns/"))?.split("/").pop() ?? "";
      if (!externalId) throw new Error("Google não retornou o ID da campanha. Confira o gerenciador antes de tentar de novo.");
      effective = { resourceNames: names };
    } else {
      const token = await metaToken(admin, conn);
      partial = await publishInstagram(remote, token, {
        accountId: conn.external_account_id, pageId: conn.config.pageId ?? "",
        instagramUserId: conn.config.instagramUserId ?? "", name: c.name,
        dailyBudgetCents: Number(c.daily_budget_cents), spec: instagramSpecSchema.parse(c.spec), image,
      }, partial, async (p) => { partial = { ...p }; await save({ effective_config: { partial } }); });
      externalId = partial.campaignId!;
      effective = { partial };
    }
    await save({ status: "paused", external_id: externalId, effective_config: effective, last_error: null });
    await log({ type: "published_paused", external_id: externalId, spec_hash: hash });
    // Fora do bloco que marca erro: a campanha já existe, e falha aqui é só "não conferido".
    let check: PostCheck | null = null;
    try {
      check = await postCheck(opts.adapter ?? providerAdapter(admin, workspaceId), { connectionId: conn.id, externalId },
        { status: "paused", dailyBudgetCents: Number(c.daily_budget_cents),
          content: expectedContent(c.channel, c.spec, partial.imageHash) });
      await save({ effective_config: { ...effective, postCheck: check } });
      await log({ type: "post_check", ...check });
      await reportDivergence(admin, workspaceId, id, check);
    } catch (e) {
      console.error("conferência pós-envio", e instanceof Error ? e.message : e);
    }
    const remoteNote = check?.status === "conferido" ? `Na plataforma: ${check.detail}`
      : check?.status === "divergente" ? `DIVERGENTE na plataforma: ${check.detail}.`
      : check?.partial ? `Não conferido: ${check.detail}` : "Estado na plataforma: não conferido.";
    return { ok: true, message: `Campanha criada PAUSADA. Revise e ative no gerenciador da plataforma. ${remoteNote} ${notes}`.trim() };
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await save({ status: "error", last_error: message });
    await log({ type: "publish_error", message, partial });
    return { ok: false, message };
  }
}
