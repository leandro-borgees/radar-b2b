/**
 * Sugere as próximas pesquisas prioritárias para fazer manualmente no LinkedIn (pedido do dono,
 * 01/01/2027): npm run linkedin:suggest -- --budget 5
 * Só sugere o termo; quem pesquisa de fato, uma consulta por vez, é uma pessoa (Claude in Chrome
 * assistido, sessão logada do dono) — nada aqui acessa o LinkedIn.
 */
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { suggestEventAwareSearches, suggestLinkedInSearches } from "@/modules/signals/linkedin-discovery";
import { termPerformance } from "@/modules/signals/term-performance";

const PERFORMANCE_WINDOW_DAYS = 90;
/** kinds da frente "sinal antecipado" ligados a um evento específico (nunca demanda explícita). */
const EVENT_KINDS = ["fair", "convention", "sponsor", "organizer", "exhibiting"];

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

  // Estratégia F (pedido do dono, evolução da inteligência LinkedIn): eventos futuros já achados pelo
  // próprio Radar geram pesquisas mais específicas (quem mais patrocina/expõe o MESMO evento), nunca
  // repetindo sozinho o nome do evento, que já provou baixa produtividade.
  const todayIso = today(ws.data.timezone);
  const futureEvents = await db.from("signals").select("company_name,kind,description,evidence")
    .eq("workspace_id", ws.data.id).in("kind", EVENT_KINDS).gte("occurs_on", todayIso).limit(50);
  const eventAware = suggestEventAwareSearches((futureEvents.data ?? []).map((r) => ({
    companyName: r.company_name, kind: r.kind, description: r.description, evidence: r.evidence,
  })));

  if (!suggestions.length && !eventAware.length) { console.log("Nenhum termo direcionado ao LinkedIn disponível na biblioteca."); return; }
  if (suggestions.length) {
    console.log(`${suggestions.length} pesquisa(s) sugerida(s) para fazer manualmente no LinkedIn (uma por vez):`);
    for (const s of suggestions) {
      console.log(`  - [${s.term.category}] ${s.query}`);
      // Reformulações (pedido do dono, 03/01/2027): se a original vier vazia, tentar uma destas antes de desistir da categoria.
      for (const alt of s.alternatives) console.log(`      ↳ se vier vazia, tentar (${alt.label}): ${alt.text}`);
    }
  }
  if (eventAware.length) {
    console.log(`\n${eventAware.length} pesquisa(s) sobre eventos futuros já conhecidos pelo Radar (estratégia F):`);
    for (const s of eventAware) console.log(`  - [${s.term.category}] ${s.query}`);
  }
}
void main();
