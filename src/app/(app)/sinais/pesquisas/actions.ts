"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";

const PATH = "/sinais/pesquisas";

/** Cadastra desligada e sem permissão de coleta: alguém confere os termos antes de ligar. */
export async function suggestSource(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const url = z.url({ protocol: /^https?$/ }).safeParse(form.get("url")).data;
  if (!url) return fail(PATH, "Endereço inválido.");
  const name = new URL(url).hostname.replace(/^www\./, "").slice(0, 120);
  const { error } = await supabase.from("signal_sources").insert({ workspace_id: workspace.id, kind: "page", name, url });
  if (error) {
    console.error(error.message);
    return fail(PATH, "Não foi possível incluir a fonte.");
  }
  revalidatePath(PATH);
  done(PATH, "Fonte incluída, desligada. Confira os termos antes de permitir a coleta.");
}
