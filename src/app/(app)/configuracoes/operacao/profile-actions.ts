"use server";
import { revalidatePath } from "next/cache";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { aiDeps } from "@/modules/ai/service";
import { PROFILE_MAX, readSite, type ProfileResult } from "@/modules/ai/site-profile";
import { audit } from "@/modules/crm/server";

const PATH = "/configuracoes/operacao";
export type SiteState = { run: number; result?: ProfileResult };

/** Só devolve o rascunho; nada é gravado. */
export async function readOperationSite(prev: SiteState): Promise<SiteState> {
  const { workspace } = await requireContext(["owner"]);
  return { run: prev.run + 1, result: await readSite(aiDeps(workspace.id), workspace.brand?.website ?? "") };
}

export async function saveProfile(form: FormData) {
  const ctx = await requireContext(["owner"]);
  const profile = String(form.get("ai_profile") ?? "").replace(/\r\n/g, "\n").trim().slice(0, PROFILE_MAX);
  // Mescla para não apagar as outras chaves da marca.
  const { data, error } = await ctx.supabase.from("workspaces")
    .update({ brand: { ...ctx.workspace.brand, ai_profile: profile } }).eq("id", ctx.workspace.id).select("id");
  if (error || !data?.length) fail(PATH, "Não foi possível salvar o perfil.");
  await audit(ctx, "update_settings", "workspaces", ctx.workspace.id);
  revalidatePath(PATH);
  done(PATH, "Perfil salvo.");
}
