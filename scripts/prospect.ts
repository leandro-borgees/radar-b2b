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
  console.log(`Comercial (A/B/C): A ${report.commercial.A} · B ${report.commercial.B} · C ${report.commercial.C}`);
  console.log(`Licitações públicas: ${report.publicPurchase.total} (${report.publicPurchase.open} com prazo ainda aberto)`);
  if (report.dismissedNoise > 0) console.log(`Descartados automaticamente (feira/organizador sem empresa prospect demonstrável): ${report.dismissedNoise}`);
  for (const t of report.terms) {
    console.log(`  - [${t.status}] ${t.term}${t.status === "error" ? ` (${t.error})` : ` — ${t.added} salvo(s), ${t.duplicates} duplicado(s)`}`);
  }
  console.log(`Revise em: ${appUrl()}/sinais`);
}
void main();
