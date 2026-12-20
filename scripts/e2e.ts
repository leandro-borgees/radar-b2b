/**
 * Validação ponta a ponta contra o Supabase real, só com dados descartáveis.
 *   tsx --env-file=.env.local scripts/e2e.ts
 *   tsx --env-file=.env.local scripts/e2e.ts --cleanup <runId>
 */
import "./e2e-guard"; // precisa ser o primeiro import
import { randomBytes } from "node:crypto";
import { admin, cleanup, findGeobrindes, must, results, scenario } from "./e2e-lib";
import { setupOp, type Op } from "./e2e-setup";
import { commercialFlow, type Flow } from "./e2e-flow";
import { campaigns, radar, reactivation } from "./e2e-modules";
import { isolation, roles, seedExtras } from "./e2e-security";

async function runScenarios(runId: string) {
  let a!: Op, b!: Op, fa: Flow | undefined, fb: Flow | undefined;
  await scenario("preparação", async () => {
    a = await setupOp(runId, "a", [
      ["owner", "owner"], ["cm", "commercial_manager"], ["sales", "sales"], ["media", "media"],
      ["production", "production"], ["finance", "finance"], ["partner", "partner"], ["partner2", "partner"],
    ]);
    b = await setupOp(runId, "b", [["owner", "owner"], ["sales", "sales"]]);
  });
  if (!a || !b) return;
  await scenario("cenários 3, 5 e 6 na operação A", async () => { fa = await commercialFlow(a, b); });
  await scenario("cenários 3, 5 e 6 na operação B", async () => { fb = await commercialFlow(b, a); });
  await scenario("cenário 2 (radar)", () => radar(a));
  await scenario("cenário 4 (campanhas)", () => campaigns(a));
  await scenario("cenário 7 (reativação)", () => reactivation(a));
  await scenario("cenários 1 e 8 (isolamento e papéis)", async () => {
    if (!fa || !fb) throw new Error("dependem do fluxo comercial completo nas duas operações");
    await seedExtras(a, fa);
    await isolation(a, b, fa, fb);
    await roles(a, fa);
  });
}

async function main() {
  const flag = process.argv.indexOf("--cleanup");
  const previous = flag >= 0 ? process.argv[flag + 1] : undefined;
  if (flag >= 0) {
    if (!previous || !/^e2e-[0-9a-f]{10}$/.test(previous)) throw new Error("uso: --cleanup <runId>");
    const problems = await cleanup(previous);
    for (const p of problems) console.log(`FALHOU  limpeza :: ${p}`);
    console.log(problems.length ? "Limpeza incompleta." : "Limpeza concluída.");
    process.exitCode = problems.length ? 1 : 0;
    return;
  }

  const runId = `e2e-${randomBytes(5).toString("hex")}`;
  const geo = await findGeobrindes();
  console.log(`Lote ${runId}. Workspace geobrindes: ${geo ? "presente (não será tocado)" : "ausente"}.`);
  console.log(`Se o processo morrer: tsx --env-file=.env.local scripts/e2e.ts --cleanup ${runId}`);
  await must(admin.from("test_runs").insert({ id: runId, note: "scripts/e2e.ts" }));

  let problems: string[] = [];
  try {
    await runScenarios(runId);
  } finally {
    problems = await cleanup(runId).catch((e: Error) => [`limpeza interrompida: ${e.message}`]);
    const failed = results.filter((r) => !r.ok);
    console.log(`\n=== resultado do lote ${runId} ===`);
    for (const r of results) console.log(`${r.ok ? "PASSOU" : "FALHOU"}  ${r.name}${r.ok ? "" : ` :: ${r.detail}`}`);
    for (const p of problems) console.log(`FALHOU  limpeza :: ${p}`);
    console.log(`\nVerificações: ${results.length}. Passaram: ${results.length - failed.length}. Falharam: ${failed.length}. Problemas de limpeza: ${problems.length}.`);
    process.exitCode = failed.length || problems.length || !results.length ? 1 : 0;
  }
}

main().catch((e: Error) => {
  console.error(`e2e abortado: ${e.message}`);
  process.exitCode = 1;
});
