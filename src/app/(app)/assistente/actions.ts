"use server";
import { promptGuidance } from "@/modules/learning/texts";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { today } from "@/lib/format";
import { HANDLERS } from "@/modules/agents/handlers";
import { pickProvider } from "@/modules/ai/provider";
import { aiDeps } from "@/modules/ai/service";
import { collectFacts } from "@/modules/assistant/facts";
import { parseIntent, proposalSchema } from "@/modules/assistant/rules";
import { answer, confirmProposal, describe, type Stored } from "@/modules/assistant/service";
import { runResearch } from "@/modules/intel/research";
import { researchDailyLimit, searchDeps } from "@/modules/intel/research-deps";
import { NO_CLAUDE } from "@/modules/signals/ai-search";

const PATH = "/assistente";
const parseResearch = (query: string) => proposalSchema.safeParse({ type: "web_research", query }).data ?? null;

export async function ask(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const question = z.string().trim().min(2).max(1000).safeParse(form.get("question")).data;
  if (!question) return fail(PATH, "Escreva uma pergunta ou um pedido com até 1.000 caracteres.");
  let problem = "";
  try {
    const save = async (role: "user" | "assistant", body: string, sources: Stored[] = []) => {
      const r = await adminClient().from("assistant_messages")
        .insert({ workspace_id: workspace.id, user_id: user.id, role, body, sources });
      if (r.error) throw new Error(r.error.message);
    };
    await save("user", question);
    const proposal = parseIntent(question);
    // Sem botão sem função: só propõe execução de agente que sabe rodar sozinho.
    if (proposal?.type === "run_agent" && !HANDLERS.some((h) => h.agent === proposal.agent && h.standalone)) {
      await save("assistant", "Esse agente ainda não tem execução sem entrada, então não dá para dispará-lo daqui.");
    } else if (proposal?.type === "web_research" && pickProvider(process.env)?.provider !== "anthropic") {
      await save("assistant", NO_CLAUDE);
    } else if (proposal) {
      let note = "";
      if (proposal.type === "run_agent") {
        const s = await supabase.from("radar_settings").select("automations_paused").eq("workspace_id", workspace.id).maybeSingle();
        if (s.data?.automations_paused) note = " Atenção: os agentes estão interrompidos, então ele só roda depois de liberar.";
      }
      await save("assistant", `Posso fazer isto, se você confirmar: ${describe(proposal)}${note}`, [{ proposal }]);
    } else {
      const facts = await collectFacts(supabase, workspace, question);
      const settings = await supabase.from("radar_settings").select("ai_monthly_token_limit").eq("workspace_id", workspace.id).maybeSingle();
      if (settings.error) throw new Error(settings.error.message);
      const deps = aiDeps(workspace.id, { tier: "standard", agent: "assistant", limit: settings.data?.ai_monthly_token_limit ?? null });
      const reply = await answer(deps, question, facts, await promptGuidance(supabase, workspace.id, "assistant"));
      const search = reply.research && pickProvider(process.env)?.provider === "anthropic"
        ? parseResearch(reply.research) : null;
      await save("assistant", search ? `${reply.body}\n\nPosso fazer isto, se você confirmar: ${describe(search)}` : reply.body,
        search ? [...reply.sources, { proposal: search }] : reply.sources);
    }
  } catch (e) {
    console.error(e);
    problem = "Não foi possível responder agora. Tente de novo.";
  }
  revalidatePath(PATH);
  if (problem) fail(PATH, problem);
  done(PATH, "Resposta registrada.");
}

export async function confirm(form: FormData) {
  const { supabase, workspace, user, role } = await requireContext(COMMERCIAL);
  const id = z.uuid().safeParse(form.get("id")).data;
  if (!id) return fail(PATH, "Proposta inválida.");
  let result: Awaited<ReturnType<typeof confirmProposal>>;
  try {
    result = await confirmProposal({ db: supabase, admin: adminClient(), workspace, userId: user.id, handlers: HANDLERS,
      canRunAgents: role === "owner" || role === "commercial_manager",
      research: async (query) => {
        const s = await supabase.from("radar_settings").select("ai_monthly_token_limit").eq("workspace_id", workspace.id).maybeSingle();
        return runResearch({ db: supabase, workspaceId: workspace.id, userId: user.id, today: today(workspace.timezone), autoSave: true,
          search: searchDeps(workspace.id, { agent: "assistant", limit: s.data?.ai_monthly_token_limit ?? null }),
          dailyLimit: researchDailyLimit(), profile: workspace.brand?.ai_profile }, query);
      } }, id);
  } catch (e) {
    console.error(e);
    result = { error: "Não foi possível executar a ação." };
  }
  if ("error" in result) return fail(PATH, result.error);
  revalidatePath(PATH);
  done(PATH, result.ok);
}
