import { today } from "@/lib/format";
import type { AgentContext, AgentHandler } from "@/modules/agents/types";
import type { SearchDeps } from "@/modules/intel/web-search";
import { discoverPartners, discoveryTarget } from "./discovery";
import { registerSuggestion, suggestPartners } from "./service";

export type SearchFactory = (ctx: AgentContext) => Promise<SearchDeps | null>;
const serverSearch: SearchFactory = async (ctx) => {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const { searchDeps } = await import("@/modules/intel/research-deps");
  return searchDeps(ctx.workspaceId, { agent: "partners", limit: (ctx.settings?.ai_monthly_token_limit as number | null | undefined) ?? null });
};

/** Uma pesquisa por execução, alternando o tipo de parceiro a cada dia. */
async function web(ctx: AgentContext, factory: SearchFactory) {
  const none = (note: string) => ({ note, created: 0, found: [] as { name: string; url: string }[] });
  const deps = await factory(ctx);
  if (!deps) return none("Pesquisa na web não configurada: falta ANTHROPIC_API_KEY.");
  const target = discoveryTarget((ctx.settings ?? {}) as Parameters<typeof discoveryTarget>[0], today(ctx.workspace.timezone));
  const r = await ctx.tool("web.search", () => ctx.tool("partnerships.save", () =>
    discoverPartners({ db: ctx.db, workspaceId: ctx.workspaceId, search: deps }, target)));
  if ("error" in r) return none(`Pesquisa na web: ${r.error}`);
  return {
    note: `Pesquisa na web "${target.what} em ${target.place}": ${r.created} novo(s) a conferir, ${r.duplicates} já registrado(s).`,
    created: r.created, found: r.found,
  };
}

export const partnersAgent = (factory: SearchFactory = serverSearch): AgentHandler => ({
  agent: "partners", kind: "partners.discover", title: "Localizar potenciais parceiros", standalone: true,
  async run(ctx) {
    const found = await ctx.tool("companies.read", () => suggestPartners(ctx.db, ctx.workspaceId, 30));
    let created = 0;
    if (found.length) {
      await ctx.tool("partnerships.save", async () => {
        for (const s of found) if ((await registerSuggestion(ctx.db, ctx.workspaceId, s, "agente de parcerias")) === "created") created++;
      });
    }
    const search = await web(ctx, factory);
    return {
      summary: `${created ? `${created} prospecto(s) de parceria registrados a partir do cadastro.` : "Nenhum novo parceiro potencial na base."} ${search.note}`,
      output: { found: found.length, created, web: search.created },
      evidence: [...search.found.map((f) => ({ label: f.name, url: f.url })),
        ...found.slice(0, 10).map((s) => ({ label: s.company.name, detail: s.evidence }))].slice(0, 15),
      ...(created || search.created ? { needsHuman: "Revisar os prospectos em Parcerias: fonte, potencial, responsável e proposta." } : {}),
    };
  },
});

export const agents: AgentHandler[] = [partnersAgent()];
