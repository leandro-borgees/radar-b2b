"use server";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { done } from "@/lib/flash";
import { probe } from "@/modules/setup/providers";

const PATH = "/configuracoes/provedores";

/** Só o proprietário: usa a chave do servidor (leitura, sem envio). */
export async function testProvider(form: FormData) {
  await requireContext(["owner"]);
  const provider = String(form.get("provider") ?? "");
  const result = await probe(provider, process.env);
  if (result.ok) done(PATH, result.message);
  redirect(`${PATH}?${new URLSearchParams({ falhou: provider, erro: result.message })}`);
}
