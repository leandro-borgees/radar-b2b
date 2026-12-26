/**
 * Inscrição, avanço, encerramento e registro manual. Nada aqui envia mensagem:
 * os passos viram tarefas e rascunhos. Aceita cliente do usuário (RLS) ou admin.
 */
import { canonicalStage } from "@/modules/crm/stages";
import type { SupabaseClient } from "@supabase/supabase-js";
import { followUpStop } from "@/modules/sales/proposal-link";
import { sha256 } from "@/lib/crypto";
import { fetchAll } from "@/modules/reports/fetch";
import { renderApproach } from "@/modules/crm/approach";
import { loadContext, must, purposeOf, type Context } from "./context";
import { openFlows } from "./flows";
import { channelBlock, contactValues, isHardBlock, type Channel, type Purpose } from "./eligibility";
import { DEFAULT_CADENCES, firstAt, nextAt, parseSteps, REEVALUATE_MAX, REEVALUATE_MIN, REEVALUATION, stopReason, type Step } from "./rules";

const now_ = () => new Date();
const DUPLICATE = "23505";

export async function ensureDefaultCadences(db: SupabaseClient, ws: string) {
  must(await db.from("cadences").upsert(DEFAULT_CADENCES.map((c) => ({ workspace_id: ws, ...c })),
    { onConflict: "workspace_id,name", ignoreDuplicates: true }));
}

type Cadence = { id: string; name: string; purpose: Purpose; steps: unknown; active: boolean };
type Enrollment = {
  id: string; cadence_id: string; opportunity_id: string; contact_id: string | null; step: number;
  status: string; next_at: string | null; started_at: string; dedupe_key?: string;
};
/** Só as inscrições abertas pelo envio da proposta (chave com a versão). */
const proposalGone = async (db: SupabaseClient, ws: string, e: Enrollment, contactId: string | null, now?: Date) =>
  e.dedupe_key?.startsWith("proposal:") ? followUpStop(db, ws, { dedupeKey: e.dedupe_key, contactId: contactId ?? e.contact_id ?? "", now }) : null;
const cadenceById = async (db: SupabaseClient, ws: string, id: string) =>
  must(await db.from("cadences").select("id,name,purpose,steps,active").eq("workspace_id", ws).eq("id", id).maybeSingle()) as Cadence | null;

export type Outcome = { ok: true; id: string } | { ok: false; reason: string };

export async function enroll(db: SupabaseClient, ws: string,
  i: { cadenceId: string; opportunityId: string; contactId?: string | null; startAt?: Date; now?: Date; dedupeKey?: string }): Promise<Outcome> {
  const no = (reason: string): Outcome => ({ ok: false, reason });
  const now = i.now ?? now_();
  const cadence = await cadenceById(db, ws, i.cadenceId);
  if (!cadence?.active) return no("Cadência inexistente ou desativada.");
  const steps = parseSteps(cadence.steps);
  if (!steps.length) return no("A cadência não tem passos.");
  const ctx = await loadContext(db, ws, i.opportunityId, i.contactId);
  if (i.contactId && !ctx.contacts.some((c) => c.id === i.contactId)) return no("Contato inválido para esta oportunidade.");
  const unproven = await missingProof(db, ws, cadence.purpose, ctx);
  if (unproven) return no(unproven);
  const refusal = stopReason(facts(cadence.purpose, ctx, false, false));
  if (refusal) return no(`Não elegível: ${refusal.reason}.`);

  const previous = must(await db.from("cadence_enrollments").select("status,dedupe_key").eq("workspace_id", ws)
    .eq("opportunity_id", i.opportunityId)) as { status: string; dedupe_key: string }[];
  const key = i.dedupeKey ?? `${i.opportunityId}:${cadence.id}`;
  if (previous.some((p) => p.dedupe_key === key)) return no("Esta oportunidade já passou por esta cadência: não há reinício.");
  if (previous.some((p) => p.status === "active" || p.status === "paused")) return no("Já existe uma cadência em andamento nesta oportunidade.");

  // Vale para a oportunidade inteira: a mesma pessoa não entra em dois acompanhamentos de origens diferentes.
  if (ctx.contact) {
    const open = await openFlows(db, ws, ctx.contact.id);
    if (open.reactivation) return no("Este contato está numa reativação em andamento.");
    if (cadence.purpose === "proposal" && open.proposalFollowup) return no("A proposta já tem acompanhamento automático no WhatsApp.");
  }

  const start = i.startAt ?? now;
  const { data, error } = await db.from("cadence_enrollments").insert({
    workspace_id: ws, cadence_id: cadence.id, opportunity_id: i.opportunityId, contact_id: ctx.contact?.id ?? null,
    started_at: start.toISOString(), next_at: firstAt(start, steps).toISOString(), dedupe_key: key,
  }).select("id").single();
  if (error) return error.code === DUPLICATE ? no("Inscrição já registrada.") : Promise.reject(new Error(error.message));
  return { ok: true, id: data.id as string };
}

/** Recompra e proposta afirmam fatos: sem registro, não se inscreve. */
export async function missingProof(db: SupabaseClient, ws: string, purpose: Purpose, ctx: Context): Promise<string | null> {
  if (purpose === "proposal") {
    const quotes = must(await db.from("quotes").select("id").eq("workspace_id", ws).eq("opportunity_id", ctx.opp.id)) as { id: string }[];
    const published = quotes.length && (must(await db.from("quote_versions").select("id").eq("workspace_id", ws)
      .in("quote_id", quotes.map((q) => q.id)).in("status", ["published", "approved", "changes_requested"]).limit(1)) as unknown[]).length;
    return published ? null : "Não há proposta publicada nesta oportunidade.";
  }
  if (purpose === "post_sale") {
    const quotes = must(await db.from("quotes").select("id").eq("workspace_id", ws).eq("opportunity_id", ctx.opp.id)) as { id: string }[];
    const versions = quotes.length ? must(await db.from("quote_versions").select("id").eq("workspace_id", ws)
      .in("quote_id", quotes.map((q) => q.id))) as { id: string }[] : [];
    const delivered = versions.length && (must(await db.from("production_orders").select("id").eq("workspace_id", ws)
      .in("quote_version_id", versions.map((v) => v.id)).eq("status", "delivered").limit(1)) as unknown[]).length;
    return delivered ? null : "Não há pedido entregue nesta oportunidade.";
  }
  if (purpose === "repurchase") {
    const company = ctx.opp.company_id;
    if (company) {
      if ((must(await db.from("past_orders").select("id").eq("workspace_id", ws).eq("company_id", company).limit(1)) as unknown[]).length) return null;
      const won = must(await db.from("opportunities").select("won_at").eq("workspace_id", ws).eq("company_id", company)) as { won_at: string | null }[];
      if (won.some((o) => o.won_at)) return null;
    }
    return "Não há compra registrada para esta empresa.";
  }
  return null;
}

const facts = (purpose: Purpose, ctx: Context, replied: boolean, needsHuman: boolean) => ({
  purpose, stageKind: ctx.stage.kind, stageName: canonicalStage(ctx.stage), replied, blocked: ctx.blocked,
  needsTriage: ctx.opp.needs_triage, protectedAccount: ctx.protectedAccount, needsHuman,
});

/** Nova avaliação D30–90: só depois de uma cadência concluída, com justificativa. */
export async function scheduleReevaluation(db: SupabaseClient, ws: string,
  i: { enrollmentId: string; days: number; justification: string; now?: Date }): Promise<Outcome> {
  const no = (reason: string): Outcome => ({ ok: false, reason });
  const now = i.now ?? now_();
  if (!Number.isInteger(i.days) || i.days < REEVALUATE_MIN || i.days > REEVALUATE_MAX) return no(`Escolha entre ${REEVALUATE_MIN} e ${REEVALUATE_MAX} dias.`);
  const why = i.justification.trim();
  if (why.length < 10) return no("Justifique a nova avaliação (mínimo de 10 caracteres).");
  const old = must(await db.from("cadence_enrollments").select("opportunity_id,contact_id,status").eq("workspace_id", ws)
    .eq("id", i.enrollmentId).maybeSingle()) as Enrollment | null;
  if (old?.status !== "done") return no("Só é possível reavaliar uma cadência concluída sem bloqueio.");
  const cadence = (must(await db.from("cadences").select("id").eq("workspace_id", ws).eq("name", REEVALUATION).limit(1)) as { id: string }[])[0];
  if (!cadence) return no("Cadências padrão ainda não foram criadas.");
  const out = await enroll(db, ws, {
    cadenceId: cadence.id, opportunityId: old.opportunity_id, contactId: old.contact_id,
    startAt: new Date(now.getTime() + i.days * 86_400_000), now, dedupeKey: `reeval:${i.enrollmentId}`,
  });
  if (out.ok) {
    must(await db.from("activities").insert({ workspace_id: ws, opportunity_id: old.opportunity_id, kind: "note",
      body: `Nova avaliação em ${i.days} dias. Justificativa: ${why.slice(0, 500)}` }));
  }
  return out;
}

export async function stopEnrollments(db: SupabaseClient, ws: string,
  target: { id?: string; opportunityId?: string; contactId?: string }, reason: string, status: "stopped" | "paused" = "stopped") {
  let n = 0;
  for (const [column, value] of [["id", target.id], ["opportunity_id", target.opportunityId], ["contact_id", target.contactId]] as const) {
    if (!value) continue;
    const rows = must(await db.from("cadence_enrollments").update({ status, stop_reason: reason, next_at: null })
      .eq("workspace_id", ws).eq(column, value).in("status", status === "paused" ? ["active"] : ["active", "paused"])
      .select("id")) as { id: string }[];
    n += rows.length;
    // Rascunho pendente não pode continuar pronto para uso, nem o da cadência já concluída.
    if (status === "stopped") {
      const all = must(await db.from("cadence_enrollments").select("id").eq("workspace_id", ws).eq(column, value)) as { id: string }[];
      if (all.length) {
        must(await db.from("outreach_messages").update({ status: "discarded", block_reason: reason })
          .eq("workspace_id", ws).in("enrollment_id", all.map((r) => r.id)).eq("status", "draft"));
      }
    }
  }
  return n;
}

/** Retomar exige nova conferência; encerradas não voltam. */
export async function resume(db: SupabaseClient, ws: string, id: string, now = now_()): Promise<Outcome> {
  const e = must(await db.from("cadence_enrollments").select("cadence_id,opportunity_id,contact_id,status")
    .eq("workspace_id", ws).eq("id", id).maybeSingle()) as Enrollment | null;
  if (e?.status !== "paused") return { ok: false, reason: "Só cadências pausadas podem ser retomadas." };
  const cadence = await cadenceById(db, ws, e.cadence_id);
  const ctx = await loadContext(db, ws, e.opportunity_id, e.contact_id);
  const refusal = cadence && stopReason(facts(cadence.purpose, ctx, false, false));
  if (refusal) return { ok: false, reason: `Não elegível: ${refusal.reason}.` };
  must(await db.from("cadence_enrollments").update({ status: "active", stop_reason: null, next_at: now.toISOString() })
    .eq("workspace_id", ws).eq("id", id).eq("status", "paused"));
  return { ok: true, id };
}

/** Descadastro pedido pela pessoa: vale para todos os canais e encerra tudo. */
export async function optOut(db: SupabaseClient, ws: string, contactId: string, reason: string) {
  const c = must(await db.from("contacts").select("id,email,phone").eq("workspace_id", ws).eq("id", contactId).maybeSingle()) as
    { id: string; email: string | null; phone: string | null } | null;
  if (!c) throw new Error("Contato não encontrado.");
  const values = contactValues(c);
  if (values.length) {
    must(await db.from("suppressions").upsert(values.map((value) => ({ workspace_id: ws, channel: "any", value, reason: reason.slice(0, 300) })),
      { onConflict: "workspace_id,channel,value", ignoreDuplicates: true }));
  }
  must(await db.from("contacts").update({ whatsapp_permission: "opted_out", permission_source: reason.slice(0, 200), permission_at: now_().toISOString() })
    .eq("workspace_id", ws).eq("id", c.id));
  await stopEnrollments(db, ws, { contactId: c.id }, "Descadastro");
  for (const o of must(await db.from("opportunities").select("id").eq("workspace_id", ws).eq("contact_id", c.id)) as { id: string }[]) {
    await stopEnrollments(db, ws, { opportunityId: o.id }, "Descadastro");
  }
  must(await db.from("outreach_messages").update({ status: "discarded", block_reason: "Descadastro" })
    .eq("workspace_id", ws).eq("contact_id", c.id).eq("status", "draft"));
}

async function replied(db: SupabaseClient, ws: string, e: Enrollment, contactId: string | null) {
  const since = e.started_at;
  const hit = async (q: PromiseLike<{ data: unknown; error: { message: string } | null }>) => (must(await q) as unknown[]).length > 0;
  if (await hit(db.from("activities").select("id").eq("workspace_id", ws).eq("opportunity_id", e.opportunity_id)
    .eq("kind", "return_manual").gt("occurred_at", since).limit(1))) return true;
  if (await hit(db.from("outreach_messages").select("id").eq("workspace_id", ws).eq("opportunity_id", e.opportunity_id)
    .eq("status", "replied").gt("created_at", since).limit(1))) return true;
  if (await hit(db.from("conversations").select("id").eq("workspace_id", ws).eq("opportunity_id", e.opportunity_id)
    .gt("last_inbound_at", since).limit(1))) return true;
  return !!contactId && hit(db.from("conversations").select("id").eq("workspace_id", ws).eq("contact_id", contactId)
    .gt("last_inbound_at", since).limit(1));
}

/**
 * Inscreve quem os critérios permitem: inbound, proposta publicada ou prospecção com pontuação A/B.
 * Nunca reinscreve quem já passou por qualquer cadência; contato não elegível fica de fora.
 */
export async function autoEnroll(db: SupabaseClient, ws: string, max = 10, now = now_()) {
  const stages = must(await db.from("funnel_stages").select("id").eq("workspace_id", ws).eq("kind", "open")) as { id: string }[];
  const cadences = must(await db.from("cadences").select("id,purpose,name").eq("workspace_id", ws).eq("active", true)) as
    { id: string; purpose: Purpose; name: string }[];
  const opps = must(await db.from("opportunities").select("id,score_class").eq("workspace_id", ws).in("stage_id", stages.map((s) => s.id))
    .order("score", { ascending: false, nullsFirst: false }).limit(200)) as { id: string; score_class: string | null }[];
  const seen = new Set((await fetchAll<{ opportunity_id: string }>((a, b) => db.from("cadence_enrollments")
    .select("opportunity_id").eq("workspace_id", ws).order("id").range(a, b))).map((e) => e.opportunity_id));
  let enrolled = 0;
  for (const o of opps.filter((x) => !seen.has(x.id))) {
    if (enrolled >= max) break;
    const ctx = await loadContext(db, ws, o.id);
    if (!ctx.contact || ctx.blocked || ctx.protectedAccount || ctx.opp.needs_triage) continue;
    // Sem e-mail nem telefone não há o que seguir.
    if (channelBlock("email", ctx.contact, ctx.suppressions, "prospecting") && channelBlock("call", ctx.contact, ctx.suppressions, "prospecting")) continue;
    const purpose = purposeOf(ctx);
    // Já atendido e ainda aberto é acompanhamento humano, não prospecção fria.
    if (purpose === "prospecting" && (!["A", "B"].includes(o.score_class ?? "") || ctx.opp.first_response_at)) continue;
    const cadence = cadences.find((c) => c.purpose === purpose && c.name !== REEVALUATION);
    if (!cadence) continue;
    if ((await enroll(db, ws, { opportunityId: o.id, cadenceId: cadence.id, contactId: ctx.contact.id, now })).ok) enrolled++;
  }
  return { enrolled, cadences: cadences.length };
}

export type AdvanceStats = { created: number; stopped: number; waiting: number; failed: number };

/** Um passo por inscrição e por execução. Repetir não duplica tarefa nem rascunho. */
export async function advanceDue(db: SupabaseClient, ws: string, now = now_()): Promise<AdvanceStats> {
  const stats: AdvanceStats = { created: 0, stopped: 0, waiting: 0, failed: 0 };
  const workspace = must(await db.from("workspaces").select("name").eq("id", ws).single()) as { name: string };
  // Todas as vencidas, paginadas: as que aguardam tarefa não podem esconder as demais.
  const rows = await fetchAll<Enrollment>((a, b) => db.from("cadence_enrollments")
    .select("id,cadence_id,opportunity_id,contact_id,step,status,next_at,started_at,dedupe_key").eq("workspace_id", ws)
    .eq("status", "active").lte("next_at", now.toISOString()).order("id").range(a, b));
  for (const e of rows) {
    try {
      await advanceOne(db, ws, workspace.name, e, now, stats);
    } catch (err) {
      stats.failed++;
      console.error("cadência", e.id, err instanceof Error ? err.message : err);
    }
  }
  return stats;
}

async function advanceOne(db: SupabaseClient, ws: string, workspaceName: string, e: Enrollment, now: Date, stats: AdvanceStats) {
  const cadence = await cadenceById(db, ws, e.cadence_id);
  if (!cadence?.active) { stats.waiting++; return; }
  // Reativação retomada depois da inscrição: a cadência espera em vez de abordar em dobro.
  if (e.contact_id && (await openFlows(db, ws, e.contact_id)).reactivation) { stats.waiting++; return; }
  const steps = parseSteps(cadence.steps);
  const step: Step | undefined = steps[e.step];
  const finish = () => db.from("cadence_enrollments").update({ status: "done", next_at: null })
    .eq("workspace_id", ws).eq("id", e.id).eq("status", "active");
  if (!step) { must(await finish()); return; }

  const ctx = await loadContext(db, ws, e.opportunity_id, e.contact_id);
  const humanQ = must(await db.from("lead_qualifications").select("needs_human").eq("workspace_id", ws)
    .eq("opportunity_id", e.opportunity_id).maybeSingle()) as { needs_human: boolean } | null;
  let stop = stopReason(facts(cadence.purpose, ctx, await replied(db, ws, e, ctx.contact?.id ?? null), !!humanQ?.needs_human));
  const block = channelBlock(step.channel, ctx.contact, ctx.suppressions, cadence.purpose);
  if (!stop && e.contact_id && !ctx.contacts.some((c) => c.id === e.contact_id)) {
    stop = { status: "stopped", reason: "Contato não pertence mais à oportunidade" };
  }
  // Proposta vencida, superada, respondida ou com link revogado também encerra.
  const gone = !stop && await proposalGone(db, ws, e, ctx.contact?.id ?? null, now);
  if (gone) stop = { status: "stopped", reason: gone };
  // Canal proibido encerra; não se escolhe outro canal no lugar.
  if (!stop && isHardBlock(block)) stop = { status: "stopped", reason: block! };
  if (stop) {
    await stopEnrollments(db, ws, { id: e.id }, stop.reason, stop.status);
    stats.stopped++;
    return;
  }
  // Não empilha passos: espera a tarefa anterior ser concluída.
  if (e.step > 0) {
    const prev = must(await db.from("tasks").select("done_at").eq("workspace_id", ws)
      .eq("dedupe_key", `cad:${e.id}:${e.step - 1}`).maybeSingle()) as { done_at: string | null } | null;
    if (prev && !prev.done_at) { stats.waiting++; return; }
  }

  const key = `cad:${e.id}:${e.step}`;
  const owner = must(await db.from("opportunities").select("owner_id").eq("workspace_id", ws).eq("id", e.opportunity_id).single()) as { owner_id: string | null };
  const title = `${cadence.name} D${step.day}: ${step.title} — ${ctx.name}${block ? ` (${block.toLowerCase()})` : ""}`.slice(0, 200);
  const task = await db.from("tasks").insert({
    workspace_id: ws, opportunity_id: e.opportunity_id, assignee_id: owner.owner_id, title, due_at: now.toISOString(),
    kind: "cadence", dedupe_key: key,
  });
  if (task.error && task.error.code !== DUPLICATE) throw new Error(task.error.message);
  if (step.channel !== "other" && !block) {
    const approach = ctx.approach(workspaceName, cadence.purpose);
    const body = step.template.trim()
      ? renderApproach(step.template, { company: ctx.name, event: null, workspace: workspaceName }) : approach.text;
    must(await db.from("outreach_messages").upsert({
      workspace_id: ws, enrollment_id: e.id, opportunity_id: e.opportunity_id, contact_id: ctx.contact?.id ?? null,
      channel: step.channel, subject: step.channel === "email" ? "Brindes personalizados" : null, body,
      context: { purpose: cadence.purpose, step: step.title, approach: approach.label, evidence: approach.evidence },
      idempotency_key: key,
    }, { onConflict: "workspace_id,idempotency_key", ignoreDuplicates: true }));
  }
  const next = nextAt(new Date(e.started_at), steps, e.step, now);
  must(await db.from("cadence_enrollments")
    .update({ step: e.step + 1, next_at: next?.toISOString() ?? null, status: next ? "active" : "done" })
    .eq("workspace_id", ws).eq("id", e.id).eq("step", e.step).eq("status", "active"));
  stats.created++;
}

export type Draft = {
  id: string; enrollment_id: string | null; opportunity_id: string; contact_id: string | null; channel: Channel; status: string;
  context: { purpose?: Purpose } & Record<string, unknown>; idempotency_key: string | null;
};

/**
 * Elegibilidade de um rascunho no momento do uso (registro manual ou envio). Encerra a cadência se couber.
 * Com `sending`, exige também contato, relação comprovada quando o provedor proíbe e-mail frio e cadência ativa.
 */
export async function draftBlock(db: SupabaseClient, ws: string, m: Draft, sending?: { provider: { allowsCold: boolean } | null; now: Date }) {
  const no = (block: string) => ({ block, contact: null, purpose: null });
  const ctx = await loadContext(db, ws, m.opportunity_id, m.contact_id);
  if (m.contact_id && !ctx.contacts.some((c) => c.id === m.contact_id)) return no("Contato não pertence a esta oportunidade.");
  if (ctx.stage.kind === "lost" || (ctx.stage.kind === "won" && !["repurchase", "post_sale"].includes(m.context?.purpose ?? ""))) return no("Oportunidade já encerrada.");
  const purpose = m.context?.purpose ?? "prospecting";
  if (m.enrollment_id) {
    const e = must(await db.from("cadence_enrollments").select("id,cadence_id,opportunity_id,contact_id,step,status,next_at,started_at,dedupe_key")
      .eq("workspace_id", ws).eq("id", m.enrollment_id).single()) as Enrollment;
    if (sending && (e.status === "paused" || e.status === "stopped")) return no("Cadência pausada ou encerrada.");
    const stop = stopReason(facts(purpose, ctx, await replied(db, ws, e, m.contact_id), false));
    if (stop) {
      await stopEnrollments(db, ws, { id: e.id }, stop.reason);
      return no(`Cadência encerrada: ${stop.reason}.`);
    }
    const gone = await proposalGone(db, ws, e, m.contact_id, sending?.now);
    if (gone) {
      await stopEnrollments(db, ws, { id: e.id }, gone);
      return no(`Cadência encerrada: ${gone}.`);
    }
  }
  const block = ctx.opp.needs_triage ? "Aguardando triagem da carteira" : ctx.protectedAccount ? "Conta em carteira protegida"
    : ctx.blocked ?? channelBlock(m.channel, ctx.contact, ctx.suppressions, purpose);
  if (block) return no(`Contato recusado: ${block}.`);
  if (sending) {
    if (!ctx.contact) return no("Sem contato definido.");
    if (sending.provider && !sending.provider.allowsCold) {
      // O propósito vem da cadência escolhida: confere o fato, não o rótulo.
      const related = purpose === "inbound" ? ctx.inbound
        : (purpose === "proposal" || purpose === "repurchase" || purpose === "post_sale") && !(await missingProof(db, ws, purpose, ctx));
      if (!related) return no("O provedor proíbe e-mail sem relação prévia: use o seu próprio e-mail e registre como feito.");
    }
  }
  return { block: null, contact: ctx.contact!, purpose };
}

/** O operador fez o contato pelo próprio canal. Confere de novo a elegibilidade no servidor. */
export async function markDone(db: SupabaseClient, ws: string, messageId: string, result: string, now = now_()): Promise<Outcome> {
  const m = must(await db.from("outreach_messages").select("id,enrollment_id,opportunity_id,contact_id,channel,status,context,idempotency_key")
    .eq("workspace_id", ws).eq("id", messageId).maybeSingle()) as Draft | null;
  if (!m || m.status !== "draft") return { ok: false, reason: "Rascunho não encontrado ou já tratado." };
  const { block } = await draftBlock(db, ws, m);
  if (block !== null) return { ok: false, reason: block };

  const at = now.toISOString();
  const saved = must(await db.from("outreach_messages").update({ status: "done_manual", occurred_at: at, result: result.slice(0, 500) || null })
    .eq("workspace_id", ws).eq("id", m.id).eq("status", "draft").select("id")) as unknown[];
  if (!saved.length) return { ok: false, reason: "Rascunho já tratado." };
  if (m.idempotency_key) {
    must(await db.from("tasks").update({ done_at: at }).eq("workspace_id", ws).eq("dedupe_key", m.idempotency_key));
  }
  await registerContact(db, ws, m.opportunity_id, `Contato feito manualmente (${m.channel})${result ? `: ${result.slice(0, 500)}` : ""}`, now);
  return { ok: true, id: m.id };
}

/**
 * Gravação única do texto de um rascunho (Cadências e diretor). Salvar não aprova nem envia: o fiscal
 * confere o texto novo na saída, e uma liberação anterior vale só para o texto antigo.
 * `shownHash`: sha256 do texto que a pessoa abriu; se outra pessoa mudou nesse meio tempo, recusa.
 */
export async function saveDraft(db: SupabaseClient, ws: string, messageId: string, body: string, shownHash?: string): Promise<Outcome> {
  const text = body.trim().slice(0, 4000);
  if (!text) return { ok: false, reason: "Ação inválida ou texto vazio." };
  const current = must(await db.from("outreach_messages").select("body").eq("workspace_id", ws).eq("id", messageId)
    .eq("status", "draft").maybeSingle()) as { body: string } | null;
  if (!current) return { ok: false, reason: "Rascunho não encontrado ou já tratado." };
  if (shownHash && sha256(current.body) !== shownHash) return { ok: false, reason: "O texto mudou desde que a tela foi aberta. Atualize e edite de novo." };
  const saved = must(await db.from("outreach_messages").update({ body: text })
    .eq("workspace_id", ws).eq("id", messageId).eq("status", "draft").select("id")) as unknown[];
  return saved.length ? { ok: true, id: messageId } : { ok: false, reason: "Não foi possível salvar." };
}

/** Descarta o rascunho e conclui a tarefa do passo, para a cadência não travar. */
export async function discardDraft(db: SupabaseClient, ws: string, messageId: string, now = now_()) {
  const rows = must(await db.from("outreach_messages").update({ status: "discarded" })
    .eq("workspace_id", ws).eq("id", messageId).eq("status", "draft").select("idempotency_key")) as { idempotency_key: string | null }[];
  if (rows[0]?.idempotency_key) {
    must(await db.from("tasks").update({ done_at: now.toISOString() }).eq("workspace_id", ws).eq("dedupe_key", rows[0].idempotency_key));
  }
  return rows.length > 0;
}

/** Histórico e primeira resposta (para o SLA). */
export async function registerContact(db: SupabaseClient, ws: string, opportunityId: string, body: string, now = now_()) {
  must(await db.from("activities").insert({ workspace_id: ws, opportunity_id: opportunityId, kind: "contact_manual", body, occurred_at: now.toISOString() }));
  must(await db.from("opportunities").update({ first_response_at: now.toISOString() })
    .eq("workspace_id", ws).eq("id", opportunityId).is("first_response_at", null));
}
