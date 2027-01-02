/**
 * Prospecção sob demanda: npm run prospect -- --budget 20 --frente todas|explicita|sinais
 * Só roda quando alguém pede explicitamente (Claude Code ou terminal). Nenhum agendamento aqui.
 */
import { today } from "@/lib/format";
import { appUrl } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { DAILY_LIMIT } from "@/modules/intel/quota";
import { searchDeps } from "@/modules/intel/research-deps";
import { parseBudget, runProspecting } from "@/modules/signals/prospecting";
import type { Front } from "@/modules/signals/prospecting-library";
import { termPerformance } from "@/modules/signals/term-performance";

const PERFORMANCE_WINDOW_DAYS = 90;

const FRENTE: Record<string, Front | "all"> = { todas: "all", explicita: "explicit", sinais: "signal" };

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  const db = adminClient();
  function must<T>(r: { data: T | null; error: { message: string } | null }): T {
    if (r.error) throw new Error(r.error.message);
    if (r.data == null) throw new Error("Operação Geobrindes não encontrada. Rode `npm run bootstrap` antes.");
    return r.data;
  }
  const ws = must<{ id: string; timezone: string }>(await db.from("workspaces").select("id,timezone").eq("slug", "geobrindes").maybeSingle());

  const budget = parseBudget(arg("budget"), DAILY_LIMIT);
  const frenteArg = arg("frente") ?? "todas";
  const front = FRENTE[frenteArg];
  if (!front) throw new Error(`Frente inválida: ${frenteArg}. Use todas, explicita ou sinais.`);

  if (budget === 0) {
    console.log("Orçamento 0: nenhuma consulta será feita.");
    return;
  }

  const report = await runProspecting({
    db, workspaceId: ws.id, userId: null, today: today(ws.timezone),
    search: searchDeps(ws.id, { agent: "prospecting" }),
  }, { budget, front });

  console.log(`Execução concluída (parou por: ${report.stoppedReason}).`);
  console.log(`Consultas: ${report.totals.queries} · achados: ${report.totals.found} · salvos: ${report.totals.added} · duplicados: ${report.totals.duplicates} · erros: ${report.totals.errors} · via LinkedIn indexado: ${report.totals.fromLinkedin}`);
  if (report.totals.linkedinZeroResults > 0) {
    console.log(`Atenção: ${report.totals.linkedinZeroResults} consulta(s) que miravam site:linkedin.com não trouxe(ram) nenhum resultado desse domínio (não foram substituídas por outra fonte).`);
  }
  console.log(`Comercial (A/B/C): A ${report.commercial.A} · B ${report.commercial.B} · C ${report.commercial.C}`);
  console.log(`Licitações públicas: ${report.publicPurchase.total} (${report.publicPurchase.open} com prazo ainda aberto)`);
  if (report.dismissedNoise > 0) console.log(`Descartados automaticamente (feira/organizador sem empresa prospect demonstrável): ${report.dismissedNoise}`);
  if (report.investigation.attempted > 0) {
    console.log(`Investigação complementar automática: ${report.investigation.attempted} sinal(is) investigado(s), ` +
      `${report.investigation.confirmed} ocasião(ões) confirmada(s), ${report.investigation.reclassified} reclassificado(s).`);
  }
  if (report.enrichment.attempted > 0) {
    console.log(`Enriquecimento de contato automático: ${report.enrichment.attempted} sinal(is) tentado(s), ${report.enrichment.found} com canal encontrado.`);
  }
  for (const t of report.terms) {
    const linkedinNote = t.linkedinTargeted ? ` [LinkedIn indexado: ${t.linkedinFound} de ${t.found}]` : "";
    console.log(`  - [${t.status}] ${t.term}${t.status === "error" ? ` (${t.error})` : ` — ${t.added} salvo(s), ${t.duplicates} duplicado(s)${linkedinNote}`}`);
  }
  console.log(`Revise em: ${appUrl()}/sinais`);

  const since = new Date(Date.now() - PERFORMANCE_WINDOW_DAYS * 86_400_000).toISOString();
  const performance = await termPerformance(db, ws.id, since);
  if (performance.length) {
    console.log(`\nDesempenho por termo (últimos ${PERFORMANCE_WINDOW_DAYS} dias, ${performance.length} termo(s) com histórico):`);
    for (const s of performance.slice(0, 5)) console.log(`  + [${s.category}] ${s.id}: ${s.added} salvo(s) em ${s.queries} consulta(s) (rendimento ${s.yield.toFixed(1)})`);
    const worst = [...performance].reverse().filter((s) => s.queries >= 2 && s.yield === 0).slice(0, 5);
    if (worst.length) {
      console.log("  Sem nenhum achado salvo em 2+ consultas (candidatos a reduzir frequência):");
      for (const s of worst) console.log(`  - [${s.category}] ${s.id}: 0 salvo(s) em ${s.queries} consulta(s)`);
    }
  }
}
void main();
