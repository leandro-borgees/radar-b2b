import type { AgentHandler } from "@/modules/agents/types";
import type { Cursor } from "@/modules/signals/pncp";
import { extraStart, scanExtras, type ExtraCursor } from "./extras";
import { scanTenders, START } from "./pncp";
import { extrasWindow, followedAgencies, loadTerms, markExtrasDone, saveTenders } from "./service";

const followup: AgentHandler = {
  agent: "tenders", kind: "tenders.followup", title: "Buscar PCA, atas e contratos no PNCP",
  async run(ctx) {
    const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: ctx.workspace.timezone })
      .format(new Date(Date.now() + offset * 86_400_000));
    // Só continua varredura que ficou pela metade; terminada, a próxima parte da última data concluída.
    const stored = await ctx.memory.get<ExtraCursor | { done: true }>("extras_cursor");
    let cursor = stored && "source" in stored ? stored : extraStart(await extrasWindow(ctx.db, ctx.workspaceId, day(-1)));
    if (cursor.source === 2) cursor = { ...cursor, from: day(-365), to: day(0) };
    const scan = await ctx.tool("pncp.read", async () => scanExtras(cursor, {
      today: day(0), terms: await loadTerms(ctx.db, ctx.workspaceId), agencies: await followedAgencies(ctx.db, ctx.workspaceId), budgetMs: 40_000,
    }));
    const saved = await ctx.tool("tenders.save", () => saveTenders(ctx.db, ctx.workspaceId, scan.found));
    if (cursor.source < 2 && (!scan.next || scan.next.source === 2) && !scan.limited) await markExtrasDone(ctx.db, ctx.workspaceId, cursor.to);
    await ctx.memory.set("extras_cursor", scan.next ?? { done: true }, "varredura do PNCP");
    return {
      summary: `PNCP (contratos, atas e PCA): ${scan.pages} página(s), ${saved.created} novo(s), ${saved.changed} alterado(s).`
        + (scan.skipped ? ` ${scan.skipped} consulta(s) falharam e foram puladas.` : "")
        + (scan.limited ? " A fonte limitou as consultas." : scan.next ? " Varredura parcial; execute de novo para continuar." : ""),
      output: { ...saved, pages: scan.pages },
      evidence: scan.found.slice(0, 10).map((p) => ({ label: p.agency, url: p.url, detail: p.object.slice(0, 200) })),
    };
  },
};

export const agents: AgentHandler[] = [{
  agent: "tenders", kind: "tenders.scan", title: "Buscar editais no PNCP", standalone: true,
  async run(ctx) {
    // Continua de onde a execução anterior parou.
    const cursor = (await ctx.memory.get<Cursor>("cursor")) ?? START;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.workspace.timezone }).format(new Date());
    const scan = await ctx.tool("pncp.read", async () =>
      scanTenders(cursor, { today, terms: await loadTerms(ctx.db, ctx.workspaceId), maxPages: 8, budgetMs: 50_000 }));
    const saved = await ctx.tool("tenders.save", () => saveTenders(ctx.db, ctx.workspaceId, scan.found));
    await ctx.memory.set("cursor", scan.next ?? START, "varredura do PNCP");
    return {
      summary: `PNCP: ${scan.pages} página(s), ${saved.created} edital(is) novo(s), ${saved.changed} alterado(s).`
        + (scan.limited ? " A fonte limitou as consultas." : scan.next ? " Varredura parcial; continua na próxima execução." : ""),
      output: { ...saved, pages: scan.pages },
      evidence: scan.found.slice(0, 10).map((p) => ({ label: p.agency, url: p.url, detail: p.object.slice(0, 200) })),
    };
  },
}, followup];
