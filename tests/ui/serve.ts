/** Sobe o Supabase falso já semeado. Uso: npx tsx tests/ui/serve.ts [porta] */
import { freshDb } from "../db-harness";
import { fakeSupabase } from "./fake-supabase";
import { seed } from "./seed";

export async function start(port: number) {
  const pg = await freshDb();
  const data = await seed(pg);
  // UI_SEM=tabela1,tabela2: imita o banco sem a migração que as cria (ex.: research_runs, da 0021).
  for (const table of process.env.UI_SEM?.split(",") ?? []) await pg.exec(`drop table public.${table} cascade`);
  const fake = await fakeSupabase(pg);
  await new Promise<void>((ok) => fake.server.listen(port, "127.0.0.1", ok));
  return { ...fake, ...data, pg };
}

if (process.argv[1]?.endsWith("serve.ts")) {
  start(Number(process.argv[2] ?? 54321)).then(({ ids }) => console.log("Supabase falso em http://127.0.0.1:" + (process.argv[2] ?? 54321), ids));
}
