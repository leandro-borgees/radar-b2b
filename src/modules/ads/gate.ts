import { specHash, validateCampaign, type Channel, type Hashable } from "./spec";

export type CampaignRow = Hashable & {
  id: string; channel: Channel; status: string; spec_hash: string | null;
  approved_hash: string | null; approved_by: string | null; approved_at: string | null; external_id: string | null;
  effective_config: Record<string, unknown> | null; last_error: string | null;
};

export const approvalValid = (c: CampaignRow) =>
  Boolean(c.approved_hash && c.approved_by && c.approved_at) && c.approved_hash === specHash(c);

/** Motivos que impedem a publicação real. Lista vazia = pode publicar. */
export function publishBlockers(c: CampaignRow, ctx: {
  liveAds: boolean; connectionStatus: string | null; approverIsOwner: boolean;
}): string[] {
  const e = validateCampaign(c);
  if (!ctx.liveAds) e.push("Publicação real desligada (ALLOW_LIVE_ADS).");
  if (ctx.connectionStatus !== "connected") e.push("Conta de anúncios não está conectada.");
  if (!approvalValid(c)) e.push("Sem aprovação de verba válida para este conteúdo.");
  else if (!ctx.approverIsOwner) e.push("Quem aprovou não é mais proprietário.");
  if (c.external_id) e.push("Campanha já publicada.");
  if (!["approved", "error"].includes(c.status)) e.push("Status atual não permite publicar.");
  return e;
}
