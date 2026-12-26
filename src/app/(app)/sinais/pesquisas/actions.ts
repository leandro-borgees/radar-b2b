"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { registerSuggestions } from "@/modules/intel/sources";

const PATH = "/sinais/pesquisas";

/** Entra como sugestão desligada e sem permissão: alguém confere os termos e aprova em Fontes. */
export async function suggestSource(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const url = z.url({ protocol: /^https?$/ }).safeParse(form.get("url")).data;
  if (!url) return fail(PATH, "Endereço inválido.");
  let added;
  try { added = await registerSuggestions(supabase, workspace.id, [{ url, reason: "Sugerida a partir das pesquisas." }]); }
  catch (e) { console.error(e); return fail(PATH, "Não foi possível incluir a fonte."); }
  if (!added) return fail(PATH, "Essa fonte já está cadastrada ou não permite coleta automática.");
  revalidatePath(PATH);
  revalidatePath("/sinais/fontes");
  done(PATH, "Fonte incluída para revisão. Confira os termos e aprove em Sinais > Fontes.");
}
