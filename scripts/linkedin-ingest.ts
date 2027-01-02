/**
 * Leva UM post do LinkedIn já encontrado e lido por uma pessoa (Claude in Chrome assistido, busca
 * manual, nunca em loop) pelo pipeline comercial existente: interpretação, classificação ABC,
 * consolidação de duplicidade, investigação complementar e enriquecimento de contato — tudo
 * reaproveitado de src/modules/signals/{ai-draft,service,enrichment}.ts, nada reconstruído aqui.
 *
 * npm run linkedin:ingest -- --url "https://linkedin.com/posts/..." --text "texto do post" [--author "Nome"] [--busca "termo usado"] [--publicado-em "AAAA-MM-DD"]
 */
import { today } from "@/lib/format";
import { appUrl } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { aiDeps } from "@/modules/ai/service";
import { searchDeps } from "@/modules/intel/research-deps";
import { ingestLinkedInPost } from "@/modules/signals/linkedin-discovery";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  const url = arg("url"), text = arg("text");
  if (!url || !text) throw new Error('Uso: npm run linkedin:ingest -- --url "..." --text "..." [--author "..."] [--busca "..."] [--publicado-em "AAAA-MM-DD"]');

  const db = adminClient();
  const ws = await db.from("workspaces").select("id,timezone").eq("slug", "geobrindes").maybeSingle();
  if (ws.error || !ws.data) throw new Error(ws.error?.message ?? "Operação Geobrindes não encontrada. Rode `npm run bootstrap` antes.");

  const outcome = await ingestLinkedInPost({
    db, workspaceId: ws.data.id, userId: null,
    ai: aiDeps(ws.data.id, { tier: "standard", agent: "linkedin_post_interpretation" }),
    economy: searchDeps(ws.data.id, { agent: "linkedin_contact", tier: "economy" }),
    standard: searchDeps(ws.data.id, { agent: "linkedin_contact", tier: "standard" }),
  }, { url, text, author: arg("author") ?? null, searchUsed: arg("busca") ?? null, postedOn: arg("publicado-em") ?? null }, today(ws.data.timezone));

  if ("error" in outcome) { console.error(`Erro: ${outcome.error}`); process.exitCode = 1; return; }
  if ("pending" in outcome) {
    console.log(`Empresa (candidata): ${outcome.candidate.companyName} · Fato: ${outcome.candidate.kind}`);
    console.log(`Pendência (${outcome.pending}): ${outcome.details}`);
    console.log(outcome.flagged
      ? `Salvo em /sinais como "Revisar" (${outcome.pending === "ambiguous_buyer" ? "comprador ambíguo" : "ocasião concluída — comprador histórico/recorrente, não demanda aberta"}) — revise manualmente antes de decidir. Ver: ${appUrl()}/sinais`
      : "Não foi possível marcar em /sinais (provável duplicidade já existente) — revise manualmente antes de decidir.");
    return;
  }

  console.log(`Empresa: ${outcome.candidate.companyName} · Fato: ${outcome.candidate.kind} · Nível: ${outcome.candidate.factLevel ?? "(não informado)"}`);
  if ("dismissedNoise" in outcome.stored) { console.log("Descartado automaticamente: site de concorrente, não de comprador."); return; }
  console.log(`Salvo: ${outcome.stored.added} novo(s) · revisão: ${outcome.stored.review} · consolidado com existente: ${outcome.stored.consolidated}`);
  if (outcome.investigation.attempted) console.log(`Investigação complementar: ocasião confirmada=${outcome.investigation.confirmed} · reclassificado=${outcome.investigation.reclassified}`);
  if (outcome.enrichment.attempted) {
    console.log(`Enriquecimento: ${outcome.enrichment.found} contato(s) encontrado(s).`);
    for (const c of outcome.enrichment.candidates ?? []) console.log(`  - [${c.kind}] ${c.channel}: ${c.value}`);
  }
  console.log(`Revise em: ${appUrl()}/sinais`);
}
void main();
