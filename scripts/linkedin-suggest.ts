/**
 * Sugere as próximas pesquisas prioritárias para fazer manualmente no LinkedIn (pedido do dono,
 * 01/01/2027): npm run linkedin:suggest -- --budget 5
 * Só sugere o termo; quem pesquisa de fato, uma consulta por vez, é uma pessoa (Claude in Chrome
 * assistido, sessão logada do dono) — nada aqui acessa o LinkedIn.
 */
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { suggestLinkedInSearches } from "@/modules/signals/linkedin-discovery";
import { termPerformance } from "@/modules/signals/term-performance";

const PERFORMANCE_WINDOW_DAYS = 90;

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  const db = adminClient();
  const ws = await db.from("workspaces").select("id,timezone").eq("slug", "geobrindes").maybeSingle();
  if (ws.error || !ws.data) throw new Error(ws.error?.message ?? "Operação Geobrindes não encontrada. Rode `npm run bootstrap` antes.");

  const budget = Math.max(1, Math.min(20, Number(arg("budget") ?? 5) || 5));
  const since = new Date(Date.now() - PERFORMANCE_WINDOW_DAYS * 86_400_000).toISOString();
  const performance = new Map((await termPerformance(db, ws.data.id, since)).map((s) => [s.id, { queries: s.queries, yield: s.yield, score: s.score }] as const));

  const suggestions = suggestLinkedInSearches({ budget, performance }, today(ws.data.timezone));
  if (!suggestions.length) { console.log("Nenhum termo direcionado ao LinkedIn disponível na biblioteca."); return; }
  console.log(`${suggestions.length} pesquisa(s) sugerida(s) para fazer manualmente no LinkedIn (uma por vez):`);
  for (const s of suggestions) console.log(`  - [${s.term.category}] ${s.query}`);
}
void main();
