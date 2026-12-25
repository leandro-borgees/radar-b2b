"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { text } from "@/modules/sales/db";
import { inspectUpload, isUploadPath, isUuid, signUpload } from "@/modules/sales/direct-upload";
import { IMAGE_MIMES, MB } from "@/modules/sales/files";
import { MOCKUP_WARNING } from "@/modules/sales/mockup";

const MAX = 8 * MB;
type Db = Awaited<ReturnType<typeof requireContext>>["supabase"];
const hasQuote = async (db: Db, workspaceId: string, quoteId: string) =>
  isUuid(quoteId) && !!(await db.from("quotes").select("id").eq("workspace_id", workspaceId).eq("id", quoteId).maybeSingle()).data;

export async function prepareMockupUpload(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const quoteId = text(form, "quote_id");
  if (!(await hasQuote(supabase, workspace.id, quoteId))) return { error: "Orçamento não encontrado." };
  return signUpload(adminClient(), {
    workspaceId: workspace.id, folder: "mockup", ownerId: quoteId, type: text(form, "type"),
    size: Number(text(form, "size")), maxBytes: MAX, allowed: IMAGE_MIMES,
  });
}

export async function saveMockup(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const quoteId = text(form, "quote_id");
  const back = `/artes/${quoteId}`;
  const path = text(form, "path");
  if (!isUploadPath(path, workspace.id, "mockup", quoteId)) return fail(back, "Envio inválido.");
  const admin = adminClient();
  const discard = async (message: string) => {
    await admin.storage.from("private-files").remove([path]);
    return fail(back, message);
  };
  const checked = await inspectUpload(admin, path, MAX);
  if ("error" in checked) return fail(back, checked.error);
  const rights = text(form, "rights_note");
  if (form.get("rights") !== "true" || !rights) return discard("Confirme o direito de uso e informe quem autorizou a marca.");
  if (!(await hasQuote(supabase, workspace.id, quoteId))) return discard("Orçamento não encontrado.");
  const productId = text(form, "product_id"), photo = text(form, "photo");
  const { data: product } = await supabase.from("products").select("name,photos").eq("workspace_id", workspace.id).eq("id", productId).maybeSingle();
  if (!product?.photos.includes(photo)) return discard("A foto não pertence ao produto.");
  const { error } = await supabase.from("creative_assets").insert({
    workspace_id: workspace.id, quote_id: quoteId, kind: "mockup", is_simulation: true, source: "rules", storage_path: path,
    body: `${product.name}. ${MOCKUP_WARNING}`, refs: [{ product_id: productId, photo }],
    license_note: `Direito de uso confirmado por ${user.email ?? user.id} em ${new Date().toISOString()}: ${rights.slice(0, 500)}`,
  });
  if (error) return discard("Não foi possível registrar a simulação.");
  done(back, "Simulação salva.");
}
