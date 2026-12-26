"use server";
import { revalidatePath } from "next/cache";
import { requireContext } from "@/lib/auth";
import { today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { aiDeps } from "@/modules/ai/service";
import { readNews, type ReadResult } from "@/modules/signals/ai-read";
import { runResearch } from "@/modules/intel/research";
import { researchDailyLimit, searchDeps } from "@/modules/intel/research-deps";
import type { SearchResult } from "@/modules/signals/ai-search";
import { saveSignals } from "@/modules/signals/service";
import { isoDate } from "@/modules/radar/text";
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
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const query = String(form.get("query") ?? "").slice(0, 500);
  try {
    const settings = await supabase.from("radar_settings").select("ai_monthly_token_limit").eq("workspace_id", workspace.id).maybeSingle();
    const result = await runResearch({ db: supabase, workspaceId: workspace.id, userId: user.id, today: today(workspace.timezone),
      search: searchDeps(workspace.id, { agent: "research", limit: settings.data?.ai_monthly_token_limit ?? null }),
      dailyLimit: researchDailyLimit(), profile: workspace.brand?.ai_profile }, query);
    return { query, result };
  } catch (e) {
    console.error(e);
    return { query, result: { error: "Não foi possível pesquisar agora." } };
  }
}

/** Sem redirecionar: os resultados de uma busca já paga continuam na tela. */
export async function saveFound(_prev: SaveState, form: FormData): Promise<SaveState> {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  // O conteúdo volta do navegador: valida tudo de novo.
  const list = form.getAll("pick").slice(0, 15).flatMap((value) => {
    try {
      const c = candidateSchema.safeParse(JSON.parse(String(value)));
      if (!c.success || c.data.kind === "ad_lead") return [];
      const published = (JSON.parse(String(value)) as { publishedOn?: unknown }).publishedOn;
      return [{ ...c.data, publishedOn: typeof published === "string" ? isoDate(published) : null }];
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
