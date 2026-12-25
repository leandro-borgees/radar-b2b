"use server";
import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { requireContext } from "@/lib/auth";
import { today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { pickProvider } from "@/modules/ai/provider";
import { aiDeps } from "@/modules/ai/service";
import { readNews, type ReadResult } from "@/modules/signals/ai-read";
import { searchSignals, type SearchResult } from "@/modules/signals/ai-search";
import { saveSignals } from "@/modules/signals/service";
import { candidateSchema } from "@/modules/signals/signal";

export type ReadState = { run: number; input: string; result?: ReadResult };
export type SearchState = { query: string; result?: SearchResult };
export type SaveState = { ok?: string; error?: string };

export async function readWithAi(prev: ReadState, form: FormData): Promise<ReadState> {
  const { workspace } = await requireContext(COMMERCIAL);
  const input = String(form.get("input") ?? "").slice(0, 100_000);
  const result = await readNews(aiDeps(workspace.id), input, today(workspace.timezone));
  return { run: prev.run + 1, input, result };
}

export async function searchSmart(_prev: SearchState, form: FormData): Promise<SearchState> {
  const { workspace } = await requireContext(COMMERCIAL);
  const query = String(form.get("query") ?? "").slice(0, 500);
  const ai = pickProvider(process.env);
  const claude = ai?.provider === "anthropic" ? new Anthropic({ apiKey: ai.apiKey, maxRetries: 0 }) : undefined;
  const result = await searchSignals({ ...aiDeps(workspace.id), claude }, query, today(workspace.timezone), workspace.brand?.ai_profile);
  return { query, result };
}

/** Sem redirecionar: os resultados de uma busca já paga continuam na tela. */
export async function saveFound(_prev: SaveState, form: FormData): Promise<SaveState> {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  // O conteúdo volta do navegador: valida tudo de novo.
  const list = form.getAll("pick").slice(0, 15).flatMap((value) => {
    try {
      const c = candidateSchema.safeParse(JSON.parse(String(value)));
      return c.success && c.data.kind !== "ad_lead" ? [c.data] : [];
    } catch { return []; }
  });
  if (!list.length) return { error: "Marque ao menos um resultado." };
  try {
    const added = await saveSignals(supabase, workspace.id, list);
    revalidatePath("/sinais");
    return { ok: added ? `${added} sinal(is) registrado(s).` : "Esses sinais já existiam." };
  } catch (e) {
    console.error(e);
    return { error: "Não foi possível salvar os sinais." };
  }
}
