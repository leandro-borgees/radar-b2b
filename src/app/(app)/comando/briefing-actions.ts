"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { saveDraft } from "@/modules/cadence/service";
import { generateBriefing } from "@/modules/director/briefing";
import { briefingSchema, validZone } from "@/modules/director/config";
import { decideItem, unblockItem } from "@/modules/director/decisions";
import { monthlyClose, weeklyReview } from "@/modules/director/review";

const MANAGERS = ["owner", "commercial_manager"] as const;
const PATH = "/comando";
const MISSING = "Não foi possível gravar. Confira se a migração 0032 foi aplicada.";

async function generate(run: (ws: string) => Promise<unknown>, ok: string, missing = MISSING) {
  const { workspace } = await requireContext([...MANAGERS]);
  let saved = false;
  try { saved = Boolean(await run(workspace.id)); }
  catch (e) { console.error(e); }
  if (!saved) return fail(PATH, missing);
  revalidatePath(PATH);
  done(PATH, ok);
}

export async function generateNow() {
  await generate((ws) => generateBriefing(adminClient(), ws), "Briefing atualizado.");
}

export async function reviewNow() {
  await generate((ws) => weeklyReview(adminClient(), ws), "Revisão da semana passada gerada.");
}

export async function closeMonthNow() {
  await generate((ws) => monthlyClose(adminClient(), ws), "Fechamento do mês anterior gerado.",
    "Não foi possível gravar o fechamento. Confira se a migração 0044 foi aplicada.");
}

export async function decidePlanItem(form: FormData) {
  const { workspace, user } = await requireContext([...MANAGERS]);
  const input = z.object({ id: z.uuid(), action: z.enum(["approve", "return", "reject", "take_over", "delegate", "pause", "resume", "unblock"]), note: z.string().max(500).default(""),
    assignee: z.union([z.uuid(), z.literal("")]).optional() })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(PATH, "Pedido inválido.");
  const { id, action, note, assignee } = input.data;
  if (action === "delegate" && !assignee) return fail(PATH, "Escolha para quem delegar.");
  if ((action === "return" || action === "reject") && !note.trim()) return fail(PATH, "Escreva o motivo para devolver ou rejeitar.");
  if (action === "unblock") {
    let problem: string | null = "Não foi possível resolver agora.";
    try { problem = await unblockItem(adminClient(), workspace.id, id, user.id, note); }
    catch (e) { console.error(e); }
    if (problem) return fail(PATH, problem);
    revalidatePath(PATH);
    return done(PATH, "Bloqueio resolvido.");
  }
  let ok = false;
  try { ok = await decideItem(adminClient(), workspace.id, id, action, user.id, note, assignee || undefined); }
  catch (e) { console.error(e); }
  if (!ok) return fail(PATH, "Não foi possível: o item mudou de situação. Atualize a página.");
  revalidatePath(PATH);
  done(PATH, "Decisão registrada.");
}

/** Edita na própria tela do item o mesmo rascunho de Cadências, com a mesma gravação. */
export async function saveItemDraft(form: FormData) {
  const { supabase, workspace } = await requireContext([...MANAGERS]);
  const input = z.object({ message: z.uuid(), shown: z.string().length(64), body: z.string() }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(PATH, "Pedido inválido.");
  let problem = "Não foi possível salvar.";
  try {
    const r = await saveDraft(supabase, workspace.id, input.data.message, input.data.body, input.data.shown);
    problem = r.ok ? "" : r.reason;
  } catch (e) { console.error(e); }
  if (problem) return fail(PATH, problem);
  revalidatePath(PATH);
  done(PATH, "Texto do rascunho salvo. Nada foi aprovado nem enviado.");
}

export async function saveBriefingConfig(form: FormData) {
  const { supabase, workspace } = await requireContext([...MANAGERS]);
  const timezone = String(form.get("timezone") ?? "").trim();
  const time = String(form.get("time") ?? "");
  if ((timezone && !validZone(timezone)) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return fail(PATH, "Confira o horário e o fuso (ex.: America/Sao_Paulo).");
  const config = briefingSchema.parse({ enabled: form.get("enabled") === "on", time, timezone, days: form.getAll("days").map(Number) });
  const current = await supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle();
  if (current.error) return fail(PATH, "Não foi possível ler a configuração atual.");
  const { error } = await supabase.from("radar_settings").upsert({
    workspace_id: workspace.id, channels: { ...(current.data?.channels as object ?? {}), briefing: config }, updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (error) return fail(PATH, "Não foi possível salvar a agenda do briefing.");
  revalidatePath(PATH);
  done(PATH, "Agenda do briefing salva.");
}
