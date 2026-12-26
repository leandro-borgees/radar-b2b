"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { brl, today } from "@/lib/format";
import { enqueue } from "@/lib/jobs";
import { adminClient } from "@/lib/supabase/admin";
import { COMMERCIAL } from "@/lib/roles";
import { optionalCents } from "@/modules/kits/enrich";
import { aiDeps } from "@/modules/ai/service";
import {
  applyReview, attachAudio, correctTranscript, createMeeting, extractFacts, getMeeting, prepareAudio, quoteDraft,
  relinkMeeting, removeMeeting, revoke,
} from "@/modules/meetings/service";
import { transcriptionConfig } from "@/modules/meetings/transcribe";
import { MAX_CHARS } from "@/modules/meetings/transcript";
import { text } from "@/modules/sales/db";

const PAGE = "/reunioes";
type Ctx = Awaited<ReturnType<typeof requireContext>>;

async function run(back: string, work: (ctx: Ctx) => Promise<[string, string?]>) {
  const ctx = await requireContext(COMMERCIAL);
  let result: [string, string?] = [""], problem = "";
  try { result = await work(ctx); }
  catch (e) { problem = e instanceof Error ? e.message : "Falha."; }
  if (problem) fail(back, problem);
  done(result[1] ?? back, result[0]);
}
const meetingPage = (form: FormData) => `${PAGE}/${encodeURIComponent(text(form, "id"))}`;

async function transcriptFrom(form: FormData) {
  const file = form.get("file");
  if (file instanceof File && file.size) {
    if (!/\.(txt|vtt|srt|md)$/i.test(file.name)) throw new Error("Envie a transcrição em TXT, VTT ou SRT.");
    if (file.size > MAX_CHARS * 2) throw new Error("Arquivo de transcrição grande demais.");
    return new TextDecoder().decode(await file.arrayBuffer());
  }
  return text(form, "transcript");
}

export async function newMeeting(form: FormData) {
  await run(PAGE, async ({ workspace, user }) => {
    const id = await createMeeting(adminClient(), workspace.id, {
      title: text(form, "title"), heldOn: text(form, "held_on"), opportunityId: text(form, "opportunity_id") || null,
      companyId: text(form, "company_id") || null, basis: text(form, "basis"), consentNote: text(form, "consent_note"),
      consentConfirmed: form.get("consent") === "on", purpose: text(form, "purpose"), participants: text(form, "participants"),
      retentionDays: Number(text(form, "retention_days")), userId: user.id,
      transcript: await transcriptFrom(form), asNotes: form.get("notes") === "on",
    });
    return ["Reunião registrada.", `${PAGE}/${id}`];
  });
}

export async function prepare(form: FormData) {
  const { workspace } = await requireContext(COMMERCIAL);
  try {
    return await prepareAudio(adminClient(), workspace.id, text(form, "id"), text(form, "type"), Number(text(form, "size")));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Falha." };
  }
}
export async function finalize(form: FormData) {
  await run(meetingPage(form), async ({ workspace }) => {
    await attachAudio(adminClient(), workspace.id, text(form, "id"), text(form, "path"));
    return ["Áudio guardado no armazenamento privado."];
  });
}

export async function requestTranscription(form: FormData) {
  await run(meetingPage(form), async ({ workspace }) => {
    if (!transcriptionConfig(process.env)) throw new Error("Transcrição automática não configurada.");
    const db = adminClient();
    const m = await getMeeting(db, workspace.id, text(form, "id"));
    if (!m?.audio_path || m.status !== "awaiting_transcript") throw new Error("Não há áudio aguardando transcrição.");
    const { error } = await db.from("meetings").update({ status: "transcribing", error: null })
      .eq("workspace_id", workspace.id).eq("id", m.id).eq("status", "awaiting_transcript");
    if (error) throw new Error(error.message);
    await enqueue(db, { workspaceId: workspace.id, kind: "meeting.transcribe", payload: { meetingId: m.id }, dedupeKey: `meeting:${m.id}:${Date.now()}` });
    return ["Transcrição na fila."];
  });
}

export async function saveTranscript(form: FormData) {
  await run(meetingPage(form), async ({ workspace }) => {
    await correctTranscript(adminClient(), workspace.id, text(form, "id"), await transcriptFrom(form));
    return ["Transcrição salva. Extraia os fatos de novo."];
  });
}

export async function runExtraction(form: FormData) {
  await run(meetingPage(form), async ({ workspace }) => {
    const r = await extractFacts(adminClient(), workspace.id, text(form, "id"), aiDeps(workspace.id));
    return [r.notice ? `${r.notice}: fatos separados por regras simples.` : "Fatos separados para revisão."];
  });
}

export async function apply(form: FormData) {
  await run(meetingPage(form), async ({ workspace, user }) => {
    const decisions = form.getAll("fact").map(String).map((id) => ({
      id, approve: form.get(`ok_${id}`) === "on", kind: text(form, `kind_${id}`), text: text(form, `text_${id}`),
      task: form.get(`task_${id}`) === "on",
      responsible: form.has(`resp_${id}`) ? text(form, `resp_${id}`) : undefined, assigneeId: text(form, `who_${id}`) || null,
    }));
    const r = await applyReview(adminClient(), workspace.id, text(form, "id"), {
      userId: user.id, decisions, deliveryFact: text(form, "delivery_fact") || null, nextActionFact: text(form, "next_fact") || null,
      confirmed: {
        quantity: text(form, "confirmed_quantity") ? Number(text(form, "confirmed_quantity")) : null,
        budgetCents: optionalCents(text(form, "confirmed_budget"), "orçamento"),
        productId: text(form, "confirmed_product") || null,
      },
    });
    return [`Revisão aplicada. ${r.tasks} tarefa(s). ${r.notes.join(" ")}`.trim()];
  });
}

export async function relink(form: FormData) {
  await run(meetingPage(form), async ({ supabase, workspace, user }) => {
    // Só o que a pessoa enxerga pela própria sessão pode ser escolhido.
    const opportunityId = text(form, "opportunity_id") || null;
    if (opportunityId) {
      const { data } = await supabase.from("opportunities").select("id").eq("workspace_id", workspace.id).eq("id", opportunityId).maybeSingle();
      if (!data) throw new Error("Oportunidade não encontrada.");
    }
    const r = await relinkMeeting(adminClient(), workspace.id, text(form, "id"), {
      opportunityId, companyId: text(form, "company_id") === "none" ? null : text(form, "company_id") || undefined,
      confirmed: form.get("confirm") === "on", userId: user.id,
    });
    return [`Vínculo atualizado. ${r.notes.join(" ")}`.trim()];
  });
}

export async function draftQuote(form: FormData) {
  await run(meetingPage(form), async ({ workspace }) => {
    const r = await quoteDraft(adminClient(), workspace.id, text(form, "id"), {
      productId: text(form, "product_id"), quantity: Number(text(form, "quantity")), billedBy: text(form, "billed_by"),
      neededBy: text(form, "needed_by") || null, today: today(workspace.timezone),
      quoteDays: workspace.commercial_rules.quote_days ?? 2, rules: workspace.commercial_rules,
    });
    const over = r.overBudgetCents ? ` Atenção: passa ${brl(r.overBudgetCents)} do orçamento confirmado do cliente.` : "";
    return [`Rascunho de proposta pronto. Confira antes de publicar.${over}`, `/cotacoes/${r.quoteId}`];
  });
}

export async function revokeMeeting(form: FormData) {
  await run(meetingPage(form), async ({ workspace }) => {
    await revoke(adminClient(), workspace.id, text(form, "id"));
    return ["Autorização revogada: áudio, texto e fatos apagados."];
  });
}
export async function deleteMeeting(form: FormData) {
  await run(meetingPage(form), async ({ workspace }) => {
    await removeMeeting(adminClient(), workspace.id, text(form, "id"));
    return ["Reunião excluída.", PAGE];
  });
}
