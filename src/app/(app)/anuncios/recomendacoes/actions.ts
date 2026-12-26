"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { analyzeAgeAudience } from "@/modules/ads/audience";
import { LIMITS } from "@/modules/ads/recommend";
import { today } from "@/lib/format";
import { storeTerms, parseTermsCsv } from "@/modules/ads/terms";
import { createTask } from "@/modules/agents/runtime";
import { agents } from "@/modules/marketing/agent";

const PAGE = "/anuncios/recomendacoes";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function runAnalysis() {
  const { workspace, user } = await requireContext(["owner", "media"]);
  let problem = "";
  try {
    const [traffic] = agents;
    await createTask(adminClient(), workspace.id, { agent: traffic.agent, kind: traffic.kind, title: traffic.title, input: {}, createdBy: user.id });
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(PAGE, problem);
  done(PAGE, "Análise na fila. O resultado aparece aqui quando o processador executar a tarefa.");
}

export async function analyzeAudience(f: FormData) {
  const { workspace } = await requireContext(["owner", "media"]);
  const since = today(workspace.timezone, new Date(Date.now() - (LIMITS.windowDays - 1) * 86_400_000));
  let summary = "", problem = "";
  try {
    const r = await analyzeAgeAudience(adminClient(), workspace.id, String(f.get("connection")), since, today(workspace.timezone));
    summary = r.total ? `${r.total} sugestão(ões) de público para revisar.` : "Sem diferença com amostra suficiente entre as faixas de idade.";
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(PAGE, problem);
  done(PAGE, summary);
}

export async function setStatus(f: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "media"]);
  const status = String(f.get("status"));
  if (!["accepted", "dismissed", "applied", "open"].includes(status)) fail(PAGE, "Situação inválida.");
  const { data, error } = await supabase.from("ad_recommendations").update({ status })
    .eq("workspace_id", workspace.id).eq("id", String(f.get("id"))).select("id");
  if (error || !data?.length) fail(PAGE, error?.message ?? "Recomendação não encontrada.");
  done(PAGE, "Situação atualizada. Nada é alterado na plataforma de anúncios.");
}

export async function importTerms(f: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "media"]);
  const file = f.get("file");
  if (!(file instanceof File) || !file.size || file.size > 2_000_000) fail(PAGE, "Envie um CSV de até 2 MB.");
  const parsed = parseTermsCsv(await (file as File).text());
  if (parsed.errors.length) fail(PAGE, `Nada foi importado. ${parsed.errors.slice(0, 5).join(" ")}`);
  let summary = "", problem = "";
  try {
    const r = await storeTerms(supabase, workspace.id, parsed.rows);
    summary = `${r.written} termos gravados.` + (r.skipped ? ` ${r.skipped} ignorados: o dia já veio da API.` : "");
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(PAGE, problem);
  done(PAGE, summary);
}
