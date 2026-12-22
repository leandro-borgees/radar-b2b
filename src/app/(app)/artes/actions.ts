"use server";
import { requireContext } from "@/lib/auth";
import { newToken, sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { must, text } from "@/modules/sales/db";
import { adminClient } from "@/lib/supabase/admin";
import { inspectUpload, isUploadPath, isUuid, signUpload } from "@/modules/sales/direct-upload";
import { ALL_MIMES, MB } from "@/modules/sales/files";

async function artState(supabase: Awaited<ReturnType<typeof requireContext>>["supabase"], workspaceId: string, quoteId: string) {
  const { data: quote } = await supabase.from("quotes").select("id").eq("workspace_id", workspaceId).eq("id", quoteId).maybeSingle();
  const { data: versions } = await supabase.from("art_versions").select("id,version").eq("workspace_id", workspaceId).eq("quote_id", quoteId)
    .order("version", { ascending: false });
  let blocked = false;
  if (versions?.length) {
    const { data: orders } = await supabase.from("production_orders").select("id").eq("workspace_id", workspaceId)
      .in("art_version_id", versions.map((v) => v.id)).neq("status", "cancelled");
    blocked = !!orders?.length;
  }
  return { quote, versions, blocked };
}
const BLOCKED = "Há ordem de produção ativa com esta arte. Cancele-a antes de trocar.";

/** Passo 1 do envio direto: devolve o caminho e o token para o navegador mandar o arquivo ao Storage. */
export async function prepareArtUpload(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const quoteId = text(form, "quote_id");
  if (!isUuid(quoteId)) return { error: "Orçamento inválido." };
  const state = await artState(supabase, workspace.id, quoteId);
  if (!state.quote) return { error: "Orçamento não encontrado." };
  if (state.blocked) return { error: BLOCKED };
  return signUpload(adminClient(), {
    workspaceId: workspace.id, folder: "art", ownerId: quoteId, type: text(form, "type"),
    size: Number(text(form, "size")), maxBytes: 25 * MB, allowed: ALL_MIMES,
  });
}

/** Passo 2: confere o arquivo já gravado e cria a nova versão da arte. */
export async function uploadArt(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const quoteId = text(form, "quote_id");
  const back = `/artes/${quoteId}`;
  const path = text(form, "path");
  if (!isUploadPath(path, workspace.id, "art", quoteId)) return fail(back, "Envio inválido.");
  const admin = adminClient();
  const checked = await inspectUpload(admin, path, 25 * MB);
  if ("error" in checked) return fail(back, checked.error);
  const discard = async (message: string) => {
    await admin.storage.from("private-files").remove([path]);
    return fail(back, message);
  };
  const state = await artState(supabase, workspace.id, quoteId);
  if (!state.quote) return discard("Orçamento não encontrado.");
  if (state.blocked) return discard(BLOCKED);
  const { data: rows, error } = await supabase.from("art_versions")
    .insert({ workspace_id: workspace.id, quote_id: quoteId, version: (state.versions?.[0]?.version ?? 0) + 1, storage_path: path }).select("id");
  if (error || !rows?.length) return discard("Não foi possível registrar a arte.");
  // Arte nova substitui as anteriores, inclusive uma já aprovada.
  await supabase.from("art_versions").update({ status: "superseded", token_hash: null })
    .eq("workspace_id", workspace.id).eq("quote_id", quoteId).neq("id", rows[0].id);
  done(back, "Arte enviada. Gere o link de aprovação.");
}

export async function createArtLink(_: { url?: string; error?: string }, form: FormData): Promise<{ url?: string; error?: string }> {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  // A aprovação fica ligada à versão publicada no momento em que o link é gerado.
  const { data: art } = await supabase.from("art_versions").select("quote_id").eq("workspace_id", workspace.id).eq("id", text(form, "id")).maybeSingle();
  if (!art) return { error: "Arte não encontrada." };
  const { data: published } = await supabase.from("quote_versions").select("id")
    .eq("workspace_id", workspace.id).eq("quote_id", art.quote_id).neq("status", "draft").limit(1);
  if (!published?.length) return { error: "Publique o orçamento antes de gerar o link da arte." };
  const token = newToken();
  const { data, error } = await supabase.from("art_versions")
    .update({ token_hash: sha256(token), token_expires_at: new Date(Date.now() + 7 * 86400_000).toISOString() })
    .eq("workspace_id", workspace.id).eq("id", text(form, "id")).eq("status", "pending").select("id");
  if (error || !data.length) return { error: error?.message ?? "Só a arte pendente pode ganhar link." };
  return { url: `${appUrl()}/arte/${token}` };
}

export async function revokeArtLink(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = `/artes/${text(form, "quote_id")}`;
  await must(supabase.from("art_versions").update({ token_hash: null, token_expires_at: null })
    .eq("workspace_id", workspace.id).eq("id", text(form, "id")).select("id"), back);
  done(back, "Link revogado.");
}
