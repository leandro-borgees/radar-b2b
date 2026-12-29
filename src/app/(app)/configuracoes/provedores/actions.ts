"use server";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { done } from "@/lib/flash";
import { probe, withTest } from "@/modules/setup/providers";

const PATH = "/configuracoes/provedores";

/** Só o proprietário: usa a chave do servidor (leitura, sem envio). */
export async function testProvider(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const provider = String(form.get("provider") ?? "");
  const result = await probe(provider, process.env);
  // Falha ao gravar não esconde o resultado do teste.
  const found = await supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle();
  const saved = found.error ? found : await supabase.from("radar_settings").upsert(
    { workspace_id: workspace.id, channels: withTest(found.data?.channels, provider, result) }, { onConflict: "workspace_id" });
  if (saved.error) console.error("resultado do teste de provedor", saved.error.message);
  if (result.ok) done(PATH, result.message);
  redirect(`${PATH}?${new URLSearchParams({ falhou: provider, erro: result.message })}`);
}
