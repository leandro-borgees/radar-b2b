"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { today } from "@/lib/format";
import { zonedToIso } from "@/modules/crm/util";
import { adminClient } from "@/lib/supabase/admin";
import { saveBrand, type BrandInput } from "@/modules/marketing/brand";
import { acceptSuggestion, briefFromItem, cancelItem, createItem, setOwner } from "@/modules/marketing/editorial";
import { cancel, markPublished, schedule } from "@/modules/marketing/publications";
import { approveForApi, confirmNotPublished, reconcile, revokeApproval } from "@/modules/marketing/social-adapter";
import { contentReview } from "@/modules/quality/reviewer";

// As tabelas da 0040 só são gravadas pelo servidor: o papel é conferido aqui.
const MANAGERS = ["owner", "commercial_manager", "media"] as const;
const EDITORS = [...MANAGERS, "sales"] as const;
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const CALENDAR = "/estudio/calendario";

export async function saveBrandAction(form: FormData) {
  const { user, workspace } = await requireContext(MANAGERS);
  const keys = ["logo_url", "rights_note", "colors", "voice", "audience", "differentials", "restrictions", "channel_tones", "visual_references"] as const;
  const res = await saveBrand(adminClient(), workspace.id, user.id, Object.fromEntries(keys.map((k) => [k, text(form, k)])) as BrandInput);
  if ("error" in res) fail("/estudio/marca", res.error!);
  done("/estudio/marca", "Perfil de marca salvo.");
}

export async function createItemAction(form: FormData) {
  const { user, workspace } = await requireContext(EDITORS);
  const res = await createItem(adminClient(), workspace.id, user.id, {
    day: text(form, "day"), theme: text(form, "theme"), objective: text(form, "objective"), segment: text(form, "segment") || null,
    channel: text(form, "channel"), product_id: text(form, "product_id") || null,
    calendar_event_id: text(form, "calendar_event_id") || null, owner_id: text(form, "owner_id") || null,
  });
  if ("error" in res) fail(CALENDAR, res.error!);
  done(CALENDAR, "Item incluído no calendário.");
}

export async function ownerAction(form: FormData) {
  const { workspace } = await requireContext(EDITORS);
  const res = await setOwner(adminClient(), workspace.id, text(form, "id"), text(form, "owner_id") || null);
  if ("error" in res) fail(CALENDAR, res.error!);
  done(CALENDAR, "Responsável atualizado.");
}

export async function acceptAction(form: FormData) {
  const { workspace } = await requireContext(EDITORS);
  const res = await acceptSuggestion(adminClient(), workspace.id, text(form, "id"), text(form, "channel"), text(form, "owner_id") || null, text(form, "day"));
  if ("error" in res) fail(CALENDAR, res.error!);
  done(CALENDAR, "Sugestão aceita. Nada foi publicado.");
}

export async function cancelItemAction(form: FormData) {
  const { workspace } = await requireContext(EDITORS);
  const res = await cancelItem(adminClient(), workspace.id, text(form, "id"));
  if ("error" in res) fail(CALENDAR, res.error!);
  done(CALENDAR, "Item cancelado.");
}

export async function briefAction(form: FormData) {
  const { workspace } = await requireContext(EDITORS);
  const res = await briefFromItem(adminClient(), workspace.id, text(form, "id"));
  if ("error" in res) fail(CALENDAR, res.error!);
  done(`/estudio/briefing/${res.briefId}`, "Briefing pronto. Crie as peças abaixo.");
}

export async function scheduleAction(form: FormData) {
  const { user, workspace } = await requireContext(MANAGERS);
  const assetId = text(form, "asset_id");
  const back = `/estudio/${encodeURIComponent(assetId)}`;
  const at = zonedToIso(text(form, "at"), workspace.timezone);
  if (!at) fail(back, "Informe data e hora.");
  const res = await schedule(adminClient(), workspace.id, user.id, { assetId, channel: text(form, "channel"), at: new Date(at!), url: text(form, "url") || null }, new Date(), contentReview(workspace.id));
  if ("error" in res) fail(back, res.error!);
  done(back, `Agendado em ${today(workspace.timezone, new Date(at!))}. Nada sai sozinho: publique manualmente ou autorize o envio por API (Facebook e Instagram). ${res.note}`);
}

export async function cancelScheduleAction(form: FormData) {
  const { workspace } = await requireContext(MANAGERS);
  const back = `/estudio/${encodeURIComponent(text(form, "asset_id"))}`;
  const res = await cancel(adminClient(), workspace.id, text(form, "id"), text(form, "reason"));
  if ("error" in res) fail(back, res.error!);
  done(back, "Agendamento cancelado.");
}

export async function publishedAction(form: FormData) {
  const { user, workspace } = await requireContext(MANAGERS);
  const back = `/estudio/${encodeURIComponent(text(form, "asset_id"))}`;
  const res = await markPublished(adminClient(), workspace.id, user.id, text(form, "id"), text(form, "url"));
  if ("error" in res) fail(back, res.error!);
  done(back, "Publicação manual registrada. Estado na rede social: não conferido (sem API).");
}

export async function apiApproveAction(form: FormData) {
  const { user, workspace } = await requireContext(["owner", "commercial_manager"]);
  const back = `/estudio/${encodeURIComponent(text(form, "asset_id"))}`;
  const res = await approveForApi(adminClient(), workspace.id, user.id, {
    publicationId: text(form, "id"), textAssetId: text(form, "text_asset_id") || null, imageAssetId: text(form, "image_asset_id") || null,
    rights: form.get("rights") === "on", illustration: form.get("illustration") === "on",
  });
  if ("error" in res) fail(back, res.error!);
  done(back, "Envio por API autorizado. Sai no horário agendado; só aparece como publicado com a confirmação da Meta.");
}

async function delivery(form: FormData, work: (ws: string, id: string) => Promise<{ ok: true } | { error: string }>, ok: string) {
  const { workspace } = await requireContext(["owner", "commercial_manager"]);
  const back = `/estudio/${encodeURIComponent(text(form, "asset_id"))}`;
  const res = await work(workspace.id, text(form, "delivery_id"));
  if ("error" in res) fail(back, res.error);
  done(back, ok);
}
export async function apiRevokeAction(form: FormData) {
  await delivery(form, (ws, id) => revokeApproval(adminClient(), ws, id), "Autorização retirada: nada será enviado.");
}
export async function apiCheckAction(form: FormData) {
  await delivery(form, (ws, id) => reconcile(adminClient(), ws, id), "Postagem encontrada e confirmada.");
}
export async function apiNotPublishedAction(form: FormData) {
  await delivery(form, (ws, id) => confirmNotPublished(adminClient(), ws, id), "Envio encerrado como não publicado. É possível autorizar de novo.");
}
