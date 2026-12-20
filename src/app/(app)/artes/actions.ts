"use server";
import { requireContext } from "@/lib/auth";
import { newToken, sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { must, text } from "@/modules/sales/db";
import { MB, readUpload, storagePath } from "@/modules/sales/files";

// A policy do bucket privado só aceita gravação dos papéis comerciais.
export async function uploadArt(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const quoteId = text(form, "quote_id");
  const back = `/artes/${quoteId}`;
  const file = form.get("file");
  if (!(file instanceof File)) fail(back, "Escolha um arquivo.");
  const upload = await readUpload(file as File, 25 * MB);
  if ("error" in upload) return fail(back, upload.error);
  const { data: quote } = await supabase.from("quotes").select("id").eq("workspace_id", workspace.id).eq("id", quoteId).maybeSingle();
  if (!quote) fail("/artes", "Orçamento não encontrado.");
  const { data: versions } = await supabase.from("art_versions").select("id,version").eq("workspace_id", workspace.id).eq("quote_id", quoteId)
    .order("version", { ascending: false });
  if (versions?.length) {
    const { data: orders } = await supabase.from("production_orders").select("id").eq("workspace_id", workspace.id)
      .in("art_version_id", versions.map((v) => v.id)).neq("status", "cancelled");
    if (orders?.length) fail(back, "Há ordem de produção ativa com esta arte. Cancele-a antes de trocar.");
  }
  const path = storagePath(workspace.id, "art", quoteId, upload.mime);
  const { error } = await supabase.storage.from("private-files").upload(path, upload.bytes, { contentType: upload.mime });
  if (error) fail(back, error.message);
  const [row] = await must(supabase.from("art_versions")
    .insert({ workspace_id: workspace.id, quote_id: quoteId, version: (versions?.[0]?.version ?? 0) + 1, storage_path: path }).select("id"), back);
  // Arte nova substitui as anteriores, inclusive uma já aprovada.
  await supabase.from("art_versions").update({ status: "superseded", token_hash: null })
    .eq("workspace_id", workspace.id).eq("quote_id", quoteId).neq("id", row.id);
  done(back, "Arte enviada. Gere o link de aprovação.");
}

export async function createArtLink(_: { url?: string; error?: string }, form: FormData): Promise<{ url?: string; error?: string }> {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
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
