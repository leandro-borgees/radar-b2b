"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { parseSteps } from "@/modules/cadence/rules";
import { decideChange, restoreVersion } from "@/modules/learning/suggestions";
import { MAX_PROMPT, readText, saveDraft, type TextKey } from "@/modules/learning/texts";

const BACK = "/resultados/estrategia/textos";
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const message = (e: unknown) => (e instanceof Error ? e.message : "Falha inesperada.");

async function run(fn: (c: Awaited<ReturnType<typeof requireContext>>) => Promise<unknown>, ok: string) {
  const context = await requireContext(["owner"]);
  let problem = "";
  try { await fn(context); } catch (e) { problem = message(e); }
  if (problem) fail(BACK, problem);
  done(BACK, ok);
}

export async function draftText(form: FormData) {
  await run(async ({ supabase, workspace, user }) => {
    const key = text(form, "key") as TextKey;
    let value: Parameters<typeof saveDraft>[3];
    if (key.startsWith("cadence:")) {
      const current = await readText(supabase, workspace.id, key);
      if (typeof current === "string") throw new Error("Texto desconhecido.");
      // Canais e quantidade de passos se editam em Cadências; aqui, dia, título e mensagem.
      value = parseSteps(current.map((s, i) => ({ channel: s.channel, day: Number(text(form, `day_${i}`)),
        title: text(form, `title_${i}`).slice(0, 120), template: text(form, `template_${i}`).slice(0, 1000) })));
      if (value.length !== current.length || value.some((s) => s.day > 365)) throw new Error("Cada passo precisa de dia (0 a 365) e título.");
    } else value = text(form, "value").slice(0, MAX_PROMPT);
    await saveDraft(supabase, workspace.id, key, value, text(form, "reason") || "Novo texto", user.email ?? "proprietário");
  }, "Rascunho salvo. Nada muda até aplicar.");
}

export async function decideText(form: FormData) {
  const decision = text(form, "decision") === "applied" ? "applied" : "rejected";
  await run(({ supabase, workspace, user }) => decideChange(supabase, workspace.id, text(form, "id"), decision, user.id),
    decision === "applied" ? "Versão aplicada." : "Rascunho descartado.");
}

export async function restoreText(form: FormData) {
  await run(({ supabase, workspace, user }) => restoreVersion(supabase, workspace.id, text(form, "id"), user.id, user.email ?? "proprietário"),
    "Versão restaurada como nova versão vigente.");
}
