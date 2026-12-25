/** Agente de enriquecimento: uma empresa por tarefa, sempre pedida explicitamente (não é agendável). */
import type { AgentHandler } from "@/modules/agents/types";
import { loadDossier } from "@/modules/companies/profile";
import { assess, loadTarget, lookup, revalidate, saveCompany, saveContacts, saveEvidence, type Deps } from "./find";

export function enrichment(deps: Deps = {}): AgentHandler {
  return {
    agent: "enrichment", kind: "enrichment.company", title: "Enriquecer empresa",
    async run(ctx, input) {
      const companyId = String(input.companyId ?? "");
      const target = await ctx.tool("companies.read", () => loadTarget(ctx.db, ctx.workspaceId, companyId));
      if (!target) return { summary: "Empresa não encontrada.", needsHuman: "informe uma empresa do cadastro." };
      const found = await ctx.tool("site.fetch", () => lookup({ domain: target.domain, pages: target.pages }, deps.get));
      const findings = await ctx.tool("companies.read", () => assess(ctx.db, ctx.workspaceId, target, found, deps.dns));
      const evidence = [...new Set(findings.items.map((i) => i.hit.pageUrl))].map((url) => ({ label: "Página consultada", url }));
      const usable = findings.items.filter((i) => i.action !== "skip" && i.status !== "invalid" && i.status !== "ineligible");
      if (!ctx.manual && ctx.autonomy !== "execute") {
        return {
          summary: `${usable.length} contato(s) encontrado(s); nada foi gravado.`, evidence,
          output: { domain: findings.domain, conflicts: findings.conflicts,
            contacts: findings.items.map((i) => ({ field: i.hit.field, value: i.hit.value, status: i.status, note: i.note, url: i.hit.pageUrl })) },
          needsHuman: usable.length ? "revisar e executar o enriquecimento pela tela da empresa." : undefined,
        };
      }
      await ctx.tool("contacts.write", () => revalidate(ctx.db, ctx.workspaceId, companyId, deps.dns));
      const saved = await ctx.tool("contacts.write", () => saveContacts(ctx.db, ctx.workspaceId, companyId, findings));
      await ctx.tool("evidence.save", () => saveEvidence(ctx.db, saved.evidence));
      const status = await ctx.tool("companies.write", () => saveCompany(ctx.db, ctx.workspaceId, target, findings));
      const dossier = await ctx.tool("companies.read", () => loadDossier(ctx.db, ctx.workspaceId, companyId));
      await ctx.tool("companies.write", async () => {
        const { error } = await ctx.db.from("companies").update({ dossier }).eq("workspace_id", ctx.workspaceId).eq("id", companyId);
        if (error) throw new Error(error.message);
      });
      return {
        summary: !findings.domain ? "Site oficial não identificado; nada a consultar."
          : !findings.reached ? "O site não pôde ser lido (fora do ar, bloqueado ou recusado pelo robots.txt)."
          : `${saved.created} contato(s) novo(s), ${saved.updated} atualizado(s).`,
        output: { status, conflicts: findings.conflicts }, evidence,
        needsHuman: findings.conflicts.length ? `conferir: ${findings.conflicts.join(" ")}` : undefined,
      };
    },
  };
}

export const agents: AgentHandler[] = [enrichment()];
