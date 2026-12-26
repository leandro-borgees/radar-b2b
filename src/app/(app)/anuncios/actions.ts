"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { sha256 } from "@/lib/crypto";
import { flag } from "@/lib/env";
import { today, toCents } from "@/lib/format";
import type { Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { checkConnection, getConnection } from "@/modules/ads/connections";
import { initialSpec, specFromForm } from "@/modules/ads/form";
import type { CampaignRow } from "@/modules/ads/gate";
import { providerAdapter } from "@/modules/ads/adapter";
import { expectedContent, mergeCheck, postCheck, preflightAd, reportDivergence, type PostCheck } from "@/modules/ads/check";
import { applyPiece, attachImage, keepImage, keepPiece, storageDownload, usableImage } from "@/modules/ads/studio-piece";
import { contentReview } from "@/modules/quality/reviewer";
import { qualitySummary } from "@/modules/quality/preflight";
import { loadAsset } from "@/modules/studio/service";
import { importFromApi, storeMetrics } from "@/modules/ads/import";
import { parseMetricsCsv } from "@/modules/ads/metrics";
import { publishCampaign } from "@/modules/ads/publish";
import { specHash, validateCampaign, type Channel } from "@/modules/ads/spec";
import { emergencyReason } from "@/modules/maintenance/emergency";

const OWNER: Role[] = ["owner"];
const EDITORS: Role[] = ["owner", "media"];
const field = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const asChannel = (v: string): Channel => (v === "instagram" ? "instagram" : "google_search");

type Ctx = Awaited<ReturnType<typeof requireContext>>;
async function load(ctx: Ctx, id: string) {
  const { data } = await ctx.supabase.from("campaigns").select("*")
    .eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle();
  if (!data) fail("/anuncios", "Campanha não encontrada.");
  return data as CampaignRow;
}
async function log(ctx: Ctx, campaignId: string, change: Record<string, unknown>) {
  const { error } = await ctx.supabase.from("campaign_changes")
    .insert({ workspace_id: ctx.workspace.id, campaign_id: campaignId, change });
  if (error) throw new Error(error.message);
}
/** A conexão precisa ser do workspace e do canal da campanha. */
async function connectionId(ctx: Ctx, id: string, channel: Channel, back: string) {
  if (!id) return null;
  const { data } = await ctx.supabase.from("connections").select("id").eq("workspace_id", ctx.workspace.id).eq("id", id)
    .eq("provider", channel === "google_search" ? "google_ads" : "instagram_ads").maybeSingle();
  if (!data) fail(back, "Conta de anúncios incompatível com o canal.");
  return id;
}

export async function createCampaign(f: FormData) {
  const ctx = await requireContext(EDITORS);
  const channel = asChannel(field(f, "channel"));
  const name = field(f, "name");
  const budget = toCents(field(f, "budget"));
  if (!name || !budget) fail("/anuncios", "Informe nome e orçamento diário.");
  const row = { channel, name, connection_id: null, daily_budget_cents: budget!, spec: initialSpec(channel) };
  const { data, error } = await ctx.supabase.from("campaigns")
    .insert({ ...row, workspace_id: ctx.workspace.id, spec_hash: specHash(row) }).select("id").single();
  if (error) fail("/anuncios", error.message);
  await log(ctx, data!.id, { type: "created" });
  done(`/anuncios/${data!.id}`, "Rascunho criado.");
}

export async function saveCampaign(f: FormData) {
  const ctx = await requireContext(EDITORS);
  const c = await load(ctx, field(f, "id"));
  const back = `/anuncios/${c.id}`;
  if (c.external_id) fail(back, "Campanha já enviada à plataforma. Duplique para criar um novo rascunho.");
  if (c.status === "publishing") fail(back, "Publicação em andamento.");
  const budget = toCents(field(f, "budget"));
  const name = field(f, "name");
  if (!budget || !name) fail(back, "Informe nome e orçamento diário.");
  const next = {
    channel: c.channel, name, daily_budget_cents: budget!,
    connection_id: await connectionId(ctx, field(f, "connection"), c.channel, back),
    spec: specFromForm(c.channel, f),
  };
  const piece = keepPiece(c.spec, next.spec);
  const image = keepImage(c.spec, piece.spec);
  next.spec = image.spec;
  const hash = specHash(next);
  const changed = hash !== specHash(c);
  const { data, error } = await ctx.supabase.from("campaigns")
    .update({ ...next, spec_hash: hash, ...(changed ? { status: "draft", last_error: null } : {}) })
    .eq("workspace_id", ctx.workspace.id).eq("id", c.id).is("external_id", null).select("id");
  if (error || !data?.length) fail(back, error?.message ?? "Não foi possível salvar.");
  if (changed) {
    await log(ctx, c.id, {
      type: "edited", spec_hash: hash,
      before: { name: c.name, daily_budget_cents: c.daily_budget_cents, spec: c.spec },
      after: { name, daily_budget_cents: budget, spec: next.spec },
    });
  }
  done(back, changed ? `Rascunho salvo. A aprovação anterior deixou de valer.${piece.dropped ? " O texto da peça do estúdio foi alterado: o vínculo com ela foi removido." : ""}${image.dropped ? " Outra imagem foi informada: a imagem do estúdio foi removida." : ""}` : "Nada mudou.");
}

export async function approveBudget(f: FormData) {
  const ctx = await requireContext(OWNER);
  const c = await load(ctx, field(f, "id"));
  const back = `/anuncios/${c.id}`;
  const hash = specHash(c);
  if (field(f, "hash") !== hash) fail(back, "O conteúdo mudou desde que a tela foi aberta. Revise e aprove de novo.");
  if (c.external_id || c.status === "publishing") fail(back, "Status não permite aprovação.");
  const problems = validateCampaign(c);
  if (problems.length) fail(back, problems.join(" "));
  const { data, error } = await ctx.supabase.from("campaigns")
    .update({ spec_hash: hash, approved_hash: hash, approved_by: ctx.user.id, approved_at: new Date().toISOString(), status: "approved" })
    .eq("workspace_id", ctx.workspace.id).eq("id", c.id).select("id");
  if (error || !data?.length) fail(back, error?.message ?? "Não foi possível aprovar.");
  await log(ctx, c.id, {
    type: "budget_approved", spec_hash: hash, daily_budget_cents: c.daily_budget_cents,
    snapshot: { name: c.name, daily_budget_cents: Number(c.daily_budget_cents), spec: c.spec },
  });
  done(back, "Verba aprovada para este conteúdo.");
}

export async function publish(f: FormData) {
  const ctx = await requireContext(OWNER);
  const c = await load(ctx, field(f, "id"));
  const back = `/anuncios/${c.id}`;
  let result = { ok: false, message: "" };
  const stopped = await emergencyReason(adminClient(), ctx.workspace.id, "ads");
  if (stopped) fail(back, stopped);
  try {
    result = await publishCampaign(ctx.supabase, adminClient(), ctx.workspace.id, c.id, { review: contentReview(ctx.workspace.id) });
  } catch (e) {
    result = { ok: false, message: message(e) };
  }
  if (result.ok) done(back, result.message);
  fail(back, result.message);
}

/** Copia o texto de uma peça aprovada para o rascunho; volta a exigir aprovação de verba. */
export async function usePiece(f: FormData) {
  const ctx = await requireContext(EDITORS);
  const c = await load(ctx, field(f, "id"));
  const back = `/anuncios/${c.id}`;
  if (c.external_id || c.status === "publishing") fail(back, "Status não permite alterar o conteúdo.");
  const asset = await loadAsset(ctx.supabase, ctx.workspace.id, field(f, "piece"));
  if (!asset) fail(back, "Peça não encontrada.");
  // A tela mostrou o antes/depois deste conteúdo; se algo mudou, mostra de novo.
  if (field(f, "hash") !== specHash(c) || field(f, "piece_hash") !== sha256(asset!.body ?? "")) {
    fail(back, "O conteúdo mudou desde a prévia. Escolha a peça de novo.");
  }
  const applied = applyPiece(c.channel, c.spec, asset!, Number(field(f, "group")) || 0);
  if ("error" in applied) fail(back, applied.error);
  const spec = (applied as { spec: Record<string, unknown> }).spec;
  const hash = specHash({ ...c, spec });
  const { data, error } = await ctx.supabase.from("campaigns").update({ spec, spec_hash: hash, status: "draft", last_error: null })
    .eq("workspace_id", ctx.workspace.id).eq("id", c.id).is("external_id", null).select("id");
  if (error || !data?.length) fail(back, error?.message ?? "Não foi possível salvar.");
  await log(ctx, c.id, {
    type: "edited", spec_hash: hash, piece: asset!.id,
    before: { name: c.name, daily_budget_cents: c.daily_budget_cents, spec: c.spec },
    after: { name: c.name, daily_budget_cents: c.daily_budget_cents, spec },
  });
  done(back, "Peça aplicada ao rascunho. A aprovação anterior deixou de valer.");
}

/** Anexa a imagem aprovada do estúdio ao rascunho do Instagram; volta a exigir aprovação de verba. */
export async function useImage(f: FormData) {
  const ctx = await requireContext(EDITORS);
  const c = await load(ctx, field(f, "id"));
  const back = `/anuncios/${c.id}`;
  if (c.external_id || c.status === "publishing") fail(back, "Status não permite alterar o conteúdo.");
  if (c.channel !== "instagram") fail(back, "Este tipo de anúncio não aceita imagem.");
  const asset = await loadAsset(ctx.supabase, ctx.workspace.id, field(f, "image"));
  if (!usableImage(asset)) fail(back, "Só imagem aprovada no estúdio entra no anúncio.");
  if (asset!.is_simulation && f.get("ilustracao") !== "on") fail(back, "Confirme que é uma ilustração, não foto do produto.");
  let bytes: Uint8Array | null = null;
  try {
    bytes = await storageDownload(adminClient())(asset!.storage_path!);
  } catch (e) {
    console.error(e);
  }
  if (!bytes) fail(back, "Não foi possível ler o arquivo da imagem.");
  const spec = attachImage(c.spec, asset!, bytes!);
  // A tela mostrou esta imagem sobre este rascunho; se algo mudou, mostra de novo.
  if (field(f, "hash") !== specHash(c) || field(f, "sha") !== spec.studioImage.sha256) {
    fail(back, "O conteúdo mudou desde a prévia. Escolha a imagem de novo.");
  }
  const hash = specHash({ ...c, spec });
  const { data, error } = await ctx.supabase.from("campaigns").update({ spec, spec_hash: hash, status: "draft", last_error: null })
    .eq("workspace_id", ctx.workspace.id).eq("id", c.id).is("external_id", null).select("id");
  if (error || !data?.length) fail(back, error?.message ?? "Não foi possível salvar.");
  await log(ctx, c.id, {
    type: "edited", spec_hash: hash, image: asset!.id,
    before: { name: c.name, daily_budget_cents: c.daily_budget_cents, spec: c.spec },
    after: { name: c.name, daily_budget_cents: c.daily_budget_cents, spec },
  });
  done(back, "Imagem aplicada ao rascunho. A aprovação anterior deixou de valer.");
}

/** Fiscal sob demanda, antes de aprovar a verba. */
export async function reviewContent(f: FormData) {
  const ctx = await requireContext(EDITORS);
  const c = await load(ctx, field(f, "id"));
  const back = `/anuncios/${c.id}`;
  let message = "", problem = "";
  try {
    const q = await preflightAd(adminClient(), ctx.workspace.id, c, contentReview(ctx.workspace.id));
    if (!q.allowed) problem = q.reason;
    else message = `${q.findings.length ? "" : "Regras sem achados. "}${qualitySummary(q)}`;
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
  }
  if (problem) fail(back, problem);
  done(back, message);
}

/** Refaz a conferência da campanha já criada: compara verba e texto e informa a situação. */
export async function recheckRemote(f: FormData) {
  const ctx = await requireContext(EDITORS);
  const c = await load(ctx, field(f, "id"));
  const back = `/anuncios/${c.id}`;
  if (!c.external_id || !c.connection_id) fail(back, "Campanha ainda não publicada.");
  if (!flag("ALLOW_LIVE_ADS")) fail(back, "Não conferido: acesso à plataforma desligado (ALLOW_LIVE_ADS).");
  const admin = adminClient();
  const check = await postCheck(providerAdapter(admin, ctx.workspace.id),
    { connectionId: c.connection_id!, externalId: c.external_id! }, {
      status: null, dailyBudgetCents: Number(c.daily_budget_cents),
      content: expectedContent(c.channel, c.spec, (c.effective_config as { partial?: { imageHash?: string } } | null)?.partial?.imageHash),
    });
  const keep = mergeCheck((c.effective_config as { postCheck?: PostCheck } | null)?.postCheck, check);
  if (keep) {
    const saved = await admin.from("campaigns").update({ effective_config: { ...c.effective_config, postCheck: keep } })
      .eq("workspace_id", ctx.workspace.id).eq("id", c.id);
    if (saved.error) fail(back, saved.error.message);
  }
  await log(ctx, c.id, { type: "post_check", ...check });
  await reportDivergence(admin, ctx.workspace.id, c.id, check);
  if (check.status === "conferido") done(back, check.detail);
  fail(back, `${check.status === "divergente" ? "Divergente" : "Não conferido"}: ${check.detail}`);
}

export async function duplicateCampaign(f: FormData) {
  const ctx = await requireContext(EDITORS);
  const c = await load(ctx, field(f, "id"));
  const row = {
    channel: c.channel, name: `${c.name} (cópia)`, connection_id: c.connection_id,
    daily_budget_cents: c.daily_budget_cents, spec: c.spec,
  };
  const { data, error } = await ctx.supabase.from("campaigns")
    .insert({ ...row, workspace_id: ctx.workspace.id, spec_hash: specHash(row) }).select("id").single();
  if (error) fail(`/anuncios/${c.id}`, error.message);
  await log(ctx, data!.id, { type: "duplicated", from: c.id });
  done(`/anuncios/${data!.id}`, "Novo rascunho criado.");
}

const CONFIG_KEYS = [
  "loginCustomerId", "qualifiedActionId", "saleActionId", "pageId", "instagramUserId", "datasetId", "whatsappDatasetId", "wabaId",
];
const configFrom = (f: FormData) =>
  Object.fromEntries(CONFIG_KEYS.filter((k) => f.has(k)).map((k) => [k, field(f, k)]));
const CONNECTIONS = "/anuncios/conexoes";

export async function createConnection(f: FormData) {
  const ctx = await requireContext(OWNER);
  const provider = field(f, "provider") === "instagram_ads" ? "instagram_ads" : "google_ads";
  const account = field(f, "account").replace(/^act_/, "").replace(/\D/g, "");
  const name = field(f, "name");
  if (!account || !name) fail(CONNECTIONS, "Informe o nome e o ID numérico da conta de anúncios.");
  const { error } = await ctx.supabase.from("connections").insert({
    workspace_id: ctx.workspace.id, provider, external_account_id: account, display_name: name, config: configFrom(f),
  });
  if (error) fail(CONNECTIONS, error.code === "23505" ? "Essa conta de anúncios já está cadastrada." : error.message);
  done(CONNECTIONS, "Conta cadastrada. Agora autorize o acesso.");
}

export async function updateConnection(f: FormData) {
  const ctx = await requireContext(OWNER);
  const conn = await getConnection(adminClient(), ctx.workspace.id, field(f, "id"));
  if (!conn) fail(CONNECTIONS, "Conexão não encontrada.");
  const { error } = await ctx.supabase.from("connections").update({ config: { ...conn!.config, ...configFrom(f) } })
    .eq("workspace_id", ctx.workspace.id).eq("id", conn!.id);
  if (error) fail(CONNECTIONS, error.message);
  done(CONNECTIONS, "Configuração salva.");
}

export async function testConnection(f: FormData) {
  const ctx = await requireContext(OWNER);
  const admin = adminClient();
  const conn = await getConnection(admin, ctx.workspace.id, field(f, "id"));
  if (!conn) fail(CONNECTIONS, "Conexão não encontrada.");
  const status = await checkConnection(admin, conn!);
  if (status === "connected") done(CONNECTIONS, "Conexão verificada.");
  fail(CONNECTIONS, "Verificação falhou. Veja o detalhe na conta.");
}

export async function disconnect(f: FormData) {
  const ctx = await requireContext(OWNER);
  const admin = adminClient();
  const conn = await getConnection(admin, ctx.workspace.id, field(f, "id"));
  if (!conn) fail(CONNECTIONS, "Conexão não encontrada.");
  const removed = await admin.from("connection_secrets").delete().eq("connection_id", conn!.id);
  if (removed.error) fail(CONNECTIONS, removed.error.message);
  const { error } = await ctx.supabase.from("connections").update({ status: "disabled", last_error: null })
    .eq("workspace_id", ctx.workspace.id).eq("id", conn!.id);
  if (error) fail(CONNECTIONS, error.message);
  done(CONNECTIONS, "Conta desativada e token apagado.");
}

/** Nova versão = nova chave do webhook de leads; a anterior deixa de ser aceita. */
export async function rotateLeadKey(f: FormData) {
  const ctx = await requireContext(OWNER);
  const conn = await getConnection(adminClient(), ctx.workspace.id, field(f, "id"));
  if (!conn || conn.provider !== "google_ads") fail(CONNECTIONS, "Conexão não encontrada.");
  const { error } = await ctx.supabase.from("connections").update({ config: { ...conn!.config, leadKeyVersion: String(Date.now()) } })
    .eq("workspace_id", ctx.workspace.id).eq("id", conn!.id);
  if (error) fail(CONNECTIONS, error.message);
  done(CONNECTIONS, "Nova chave gerada. Atualize o formulário no Google Ads.");
}

const METRICS = "/anuncios/metricas";

export async function importApi(f: FormData) {
  const ctx = await requireContext(EDITORS);
  let summary = "", problem = "";
  try {
    const r = await importFromApi(adminClient(), ctx.workspace.id, field(f, "connection"), field(f, "since"), field(f, "until"));
    summary = `${r.written} linhas gravadas.` +
      (r.excluded ? ` ${r.excluded} linhas fora do Instagram ignoradas.` : "") +
      (r.divergences.length ? ` Divergências: ${r.divergences.slice(0, 3).join("; ")}.` : "");
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(METRICS, problem);
  done(METRICS, summary);
}

export async function importCsv(f: FormData) {
  const ctx = await requireContext(EDITORS);
  const file = f.get("file");
  if (!(file instanceof File) || !file.size || file.size > 2_000_000) fail(METRICS, "Envie um CSV de até 2 MB.");
  const currency = field(f, "currency").toUpperCase() || "BRL";
  if (!/^[A-Z]{3}$/.test(currency)) fail(METRICS, "Moeda inválida.");
  const timezone = field(f, "timezone") || ctx.workspace.timezone;
  try { today(timezone); } catch { fail(METRICS, "Fuso inválido."); }
  const parsed = parseMetricsCsv(await (file as File).text(), { channel: asChannel(field(f, "channel")), currency, timezone });
  if (parsed.errors.length) fail(METRICS, `Nada foi importado. ${parsed.errors.slice(0, 5).join(" ")}`);
  let summary = "", problem = "";
  try {
    const r = await storeMetrics(ctx.supabase, ctx.workspace.id, parsed.rows);
    summary = `${r.written} linhas importadas.` + (r.skipped ? ` ${r.skipped} ignoradas: o dia já veio da API.` : "");
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(METRICS, problem);
  done(METRICS, summary);
}
