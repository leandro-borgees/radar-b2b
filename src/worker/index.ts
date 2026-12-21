import { tick } from "./tick";

const once = process.argv.includes("--once");

async function main() {
  do {
    await tick().catch((e: Error) => console.error(JSON.stringify({ level: "error", tick: e.message })));
    if (!once) await new Promise((r) => setTimeout(r, 30_000));
  } while (!once);
}
void main();
