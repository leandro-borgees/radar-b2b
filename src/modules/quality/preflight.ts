/**
 * Conferência independente antes de cada saída: quem gera o texto não é quem o aprova.
 * Exige cliente service_role. Falha de leitura dos dados propaga (nada sai); falta da tabela
 * de achados (migração 0033) só desliga o registro e a liberação, nunca as regras.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { linkCheck, proposalCheck } from "@/modules/sales/proposal-check";
import { readLink } from "@/modules/sales/proposal-link";
import { publicItems } from "@/modules/sales/pricing";
import { must } from "@/modules/whatsapp/context";
import { forReview } from "./semantic";
import { RULES, amountsIn, checkContent, finding, validRecipient, verdict, type Backing, type Finding, type Origin, type Result } from "./rules";

export const HELD = "Retido para revisão de qualidade";
export const REFUSED = "Bloqueado pelo fiscal de qualidade";
export const EXHAUSTED = "limite de tentativas";
export const MAX_ATTEMPTS = 3;
const DAY = 86400_000;
const SENT = ["accepted", "sent", "delivered", "read", "recorded"];

export type Channel = "whatsapp" | "email" | "webchat";
/** Conteúdo publicado (anúncio, peça, material): sem destinatário. Gravar exige a migração 0048. */
export type ContentChannel = "ad" | "piece" | "material";
export type Review = {
  status: "nao_configurada" | "indisponivel" | "sem_achados" | "achados";
  /** Texto maior que o limite da IA: só o começo foi lido. */
  partial?: boolean; issues: { excerpt: string; reason: string }[];
};
export type Reviewer = (text: string) => Promise<Review>;
export const reviewNote = (r: Review) => ({
  nao_configurada: "Revisão por IA: não configurada.",
  indisponivel: "Revisão por IA indisponível: texto conferido só pelas regras.",
  sem_achados: "Revisão por IA sem achados.",
  achados: `Revisão por IA apontou ${r.issues.length} ponto(s) para conferir.`,
})[r.status] + (r.partial ? " Revisão parcial: o texto passa do limite." : "");
export type Action = {
  channel: Channel; origin: Origin; subjectId: string; to: string; text: string;
  opportunityId?: string | null; idempotencyKey?: string | null;
  /** Texto de modelo aprovado internamente. */
  approvedTexts?: string[];
  /** Onde procurar repetição: a conversa (WhatsApp/webchat) ou o contato (e-mail). */
  conversationId?: string | null; contactId?: string | null;
  /** Só o corpo, quando `text` inclui o assunto. */
  repeatText?: string;
  now?: Date;
  /** Revisor por IA: camada extra, só quando as regras deixariam passar. Nunca libera nada. */
  review?: Reviewer;
};
export type Preflight = { allowed: boolean; result: Result; findings: Finding[]; reason: string; reviewed?: boolean };

const missingTable = (e: { code?: string }) => e.code === "42P01" || e.code === "PGRST205";

async function backingFor(db: SupabaseClient, ws: string, a: Action, now: Date): Promise<Backing> {
  const texts = [...(a.approvedTexts ?? [])];
  const amounts: number[] = [];
  const entries = must(await db.from("knowledge_entries").select("answer,approved_at").eq("workspace_id", ws).eq("audience", "public")) as
    { answer: string; approved_at: string | null }[] | null;
  texts.push(...(entries ?? []).filter((e) => e.approved_at).map((e) => e.answer));
  if (a.opportunityId) {
    const quotes = must(await db.from("quotes").select("id").eq("workspace_id", ws).eq("opportunity_id", a.opportunityId)) as { id: string }[] | null;
    const versions = quotes?.length
      ? (must(await db.from("quote_versions").select("items,total_cents,freight_cents,discount_cents,valid_until,delivery_estimate,scope")
          .eq("workspace_id", ws).in("quote_id", quotes.map((q) => q.id)).in("status", ["published", "approved"])) ?? []) as
          { items: unknown; total_cents: number; freight_cents: number; discount_cents: number; valid_until: string; delivery_estimate: string | null; scope: string | null }[]
      : [];
    const today = now.toISOString().slice(0, 10);
    for (const v of versions) {
      if (new Date(v.valid_until).toISOString().slice(0, 10) < today) continue;
      amounts.push(Number(v.total_cents), Number(v.freight_cents), Number(v.discount_cents),
        ...publicItems(v.items).flatMap((i) => [i.unit_price_cents, i.unit_price_cents * i.quantity]));
      if (v.scope) texts.push(v.scope);
      if (v.delivery_estimate) {
        const [y, m, d] = new Date(v.delivery_estimate).toISOString().slice(0, 10).split("-");
        texts.push(`dia ${d}/${m}/${y}, até ${d}/${m}/${y}`);
      }
    }
  }
  return { amounts, texts };
}

/** Envio de proposta (manual, repetido ou automático) refaz as conferências de margem, validade e link. */
async function proposalFindings(db: SupabaseClient, ws: string, a: Action, now: Date): Promise<{ findings: Finding[]; amounts: number[] }> {
  const versionId = a.idempotencyKey!.slice("proposal:".length);
  const bad = (why: string) => ({ findings: [finding("proposta", "hard", why)], amounts: [] });
  const check = await proposalCheck(db, ws, versionId, now);
  if (!check.ok) return bad(check.reason);
  const amounts = [check.total];
  if (amountsIn(a.text).some((m) => m.cents !== check.total) || !amountsIn(a.text).length) return bad("Valor do texto diferente da versão publicada.");
  const secrets = [...a.text.matchAll(/\/p\/([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
  if (secrets.length !== 1) return bad("Link da proposta ausente ou duplicado.");
  const link = must(await db.from("proposal_links").select("quote_id,revoked_at,expires_at").eq("workspace_id", ws)
    .eq("token_hash", sha256(secrets[0])).maybeSingle()) as { quote_id: string; revoked_at: string | null; expires_at: string } | null;
  if (!link || link.quote_id !== check.quoteId || link.revoked_at || new Date(link.expires_at) <= now) return bad("Link não vale para esta versão.");
  return { findings: [], amounts };
}

type LinkTarget = Pick<Action, "text" | "opportunityId" | "contactId" | "conversationId">;
const appHosts = () => { try { return [new URL(appUrl()).host]; } catch { return []; } };

/** Para caminhos que não passam pelo envio (wa.me): motivo para não liberar o texto, ou null. */
export async function pastedLinkBlock(db: SupabaseClient, ws: string, a: LinkTarget, now = new Date()) {
  const [first] = await pastedLinks(db, ws, a, now);
  return first ? first.evidence || "Link de proposta recusado." : null;
}

/**
 * Link de proposta colado num texto qualquer: as mesmas conferências do envio de proposta
 * (revogação, expiração, validade, margem) e o destinatário tem de ser o dono da cotação.
 */
async function pastedLinks(db: SupabaseClient, ws: string, a: LinkTarget, now: Date) {
  const ownHosts = appHosts();
  const findings: Finding[] = [];
  const bad = (why: string) => findings.push(finding("proposta", "hard", why));
  for (const [, host, token] of a.text.matchAll(/(?:https?:\/\/)?([^\s/]*)\/p\/([A-Za-z0-9_-]{32})(?![A-Za-z0-9_-])/g)) {
    const link = await readLink(db, token, ws);
    if (!link) {
      if (ownHosts.includes(host.toLowerCase())) bad("Link de proposta desconhecido.");
      continue;
    }
    if (link.revoked_at || new Date(link.expires_at) <= now) { bad("Link de proposta expirado ou revogado."); continue; }
    const check = await linkCheck(db, ws, link.quote_id, now);
    if (!check.ok) { bad(check.reason); continue; }
    if (link.quote_version_id && link.quote_version_id !== check.version.id) { bad("O link é de uma versão superada."); continue; }
    if (!await ownsQuote(db, ws, a, link.quote_id)) bad("Este link é da proposta de outro cliente.");
  }
  return findings;
}

async function ownsQuote(db: SupabaseClient, ws: string, a: LinkTarget, quoteId: string) {
  const quote = must(await db.from("quotes").select("opportunity_id").eq("workspace_id", ws).eq("id", quoteId).single()) as { opportunity_id: string };
  if (a.opportunityId === quote.opportunity_id) return true;
  const contactId = a.contactId ?? (a.conversationId
    ? (must(await db.from("conversations").select("contact_id").eq("workspace_id", ws).eq("id", a.conversationId).maybeSingle()) as
        { contact_id: string | null } | null)?.contact_id
    : null);
  if (!contactId) return false;
  const opp = must(await db.from("opportunities").select("contact_id,company_id").eq("workspace_id", ws).eq("id", quote.opportunity_id).single()) as
    { contact_id: string | null; company_id: string | null };
  if (opp.contact_id === contactId) return true;
  const contact = must(await db.from("contacts").select("company_id").eq("workspace_id", ws).eq("id", contactId).maybeSingle()) as { company_id: string | null } | null;
  return !!opp.company_id && contact?.company_id === opp.company_id;
}

async function repeated(db: SupabaseClient, ws: string, a: Action, now: Date) {
  // E-mail já tem o limite de um por endereço a cada 24 h: a repetição olha uma semana.
  const since = new Date(now.getTime() - (a.channel === "email" ? 7 : 1) * DAY).toISOString();
  if (a.channel === "email") {
    if (!a.contactId) return false;
    const rows = must(await db.from("outreach_messages").select("id,body").eq("workspace_id", ws).eq("contact_id", a.contactId)
      .eq("channel", "email").in("status", ["sent", "replied"]).gte("occurred_at", since).limit(50)) as { id: string; body: string }[] | null;
    return (rows ?? []).some((r) => r.id !== a.subjectId && r.body === (a.repeatText ?? a.text));
  }
  if (!a.conversationId || !a.text) return false;
  const rows = must(await db.from("messages").select("id,body,status").eq("workspace_id", ws).eq("conversation_id", a.conversationId)
    .in("direction", ["out", "manual_log"]).gte("created_at", since).limit(100)) as { id: string; body: string | null; status: string }[] | null;
  return (rows ?? []).some((r) => r.id !== a.subjectId && SENT.includes(r.status) && r.body === a.text);
}

const taskKey = (subjectId: string, hash: string) => `quality:${subjectId}:${hash.slice(0, 16)}`;

type Row = { id: string; status: string; attempts: number; findings: Finding[] };

export async function preflight(db: SupabaseClient, ws: string, a: Action): Promise<Preflight> {
  const now = a.now ?? new Date();
  const proposal = a.idempotencyKey?.startsWith("proposal:") ? await proposalFindings(db, ws, a, now) : null;
  const backing = await backingFor(db, ws, a, now);
  backing.amounts.push(...proposal?.amounts ?? []);
  const own = appHosts();
  const findings = [
    ...validRecipient(a.channel, a.to) ? [] : [finding("destinatario", "hard")],
    ...proposal?.findings ?? await pastedLinks(db, ws, a, now),
    ...checkContent(a.text, { origin: a.origin, backing, trustedHosts: own }),
    // O texto fixo do atendimento pode se repetir no chat, onde o visitante pergunta duas vezes.
    ...a.channel !== "webchat" && await repeated(db, ws, a, now) ? [finding("repetida", "soft")] : [],
  ];
  const ai = await messageFindings(db, ws, a, findings);
  return { ...await judge(db, ws, a, [...findings, ...ai.findings], now), reviewed: ai.reviewed };
}

/** Nomes da conversa, do contato e da empresa, para não irem à IA. */
async function knownNames(db: SupabaseClient, ws: string, a: Action) {
  const conv = a.conversationId ? must(await db.from("conversations").select("contact_id,referral").eq("workspace_id", ws)
    .eq("id", a.conversationId).maybeSingle()) as { contact_id: string | null; referral: { name?: string; company?: string } | null } | null : null;
  const opp = a.opportunityId ? must(await db.from("opportunities").select("contact_id,company_id").eq("workspace_id", ws)
    .eq("id", a.opportunityId).maybeSingle()) as { contact_id: string | null; company_id: string | null } | null : null;
  const ids = [a.contactId, conv?.contact_id, opp?.contact_id].filter((i): i is string => !!i);
  const contacts = ids.length ? (must(await db.from("contacts").select("name,company_id").eq("workspace_id", ws).in("id", ids)) ?? []) as
    { name: string | null; company_id: string | null }[] : [];
  const companyIds = [opp?.company_id, ...contacts.map((c) => c.company_id)].filter((i): i is string => !!i);
  const companies = companyIds.length
    ? (must(await db.from("companies").select("name").eq("workspace_id", ws).in("id", companyIds)) ?? []) as { name: string | null }[] : [];
  return {
    people: [conv?.referral?.name, ...contacts.map((c) => c.name)].filter((n): n is string => !!n),
    companies: [conv?.referral?.company, ...companies.map((c) => c.name)].filter((n): n is string => !!n),
  };
}

/**
 * Pontos da IA sobre a mensagem. Não chama quando a regra já bloqueou, quando o texto é fixo e
 * aprovado (modelo ou proposta) ou quando este texto já foi decidido ou retido pela IA: nesses casos
 * vale o que está gravado, para uma nova tentativa não soltar o que ficou retido. Falha da IA não muda nada.
 */
async function messageFindings(db: SupabaseClient, ws: string, a: Action, rules: Finding[]): Promise<{ findings: Finding[]; reviewed: boolean }> {
  const skip = { findings: [], reviewed: false };
  if (!a.review || !a.text.trim() || verdict(rules, a.origin) !== "APROVADO"
    || a.idempotencyKey?.startsWith("proposal:") || a.approvedTexts?.includes(a.text)) return skip;
  try {
    const saved = await db.from("quality_findings").select("status,findings").eq("workspace_id", ws)
      .eq("channel", a.channel).eq("subject_id", a.subjectId).eq("content_hash", sha256(`${a.to}\n${a.text}`)).maybeSingle();
    const row = (saved.data ?? null) as { status: string; findings: Finding[] } | null;
    const kept = (row?.findings ?? []).filter((f) => f.rule === "revisao_ia");
    if (row && (kept.length || row.status === "released" || row.status === "dismissed")) return { findings: kept, reviewed: false };
    const { people, companies } = await knownNames(db, ws, a);
    const review = await a.review(forReview(a.text, people, companies));
    return { findings: review.issues.map((i) => finding("revisao_ia", "soft", `${i.excerpt} (${i.reason})`)), reviewed: true };
  } catch (e) {
    console.error("revisão por IA", e instanceof Error ? e.message : e);
    return { findings: [], reviewed: true };
  }
}

/** O que mostrar a quem publica: os avisos das regras e da IA, e o estado da revisão. */
export function qualitySummary(q: { note: string; findings?: Finding[] }) {
  const list = (q.findings ?? []).filter((f) => f.severity === "soft").map((f) => `${RULES[f.rule][0]}${f.evidence ? ` (${f.evidence})` : ""}`);
  return [list.length ? `Atenção, revise: ${list.join("; ")}.` : "", q.note].filter(Boolean).join(" ");
}

export type Content = {
  /** Achados conferidos por quem chama (ex.: margem). */
  findings?: Finding[];
  channel: ContentChannel; subjectId: string; text: string; backing?: Backing; review?: Reviewer; now?: Date;
};
/**
 * Conferência antes de publicar. Regra crítica bloqueia; o resto é aviso para quem publica. A IA só
 * acrescenta avisos: não roda quando a regra já bloqueou e não tem como liberar nada.
 */
export async function preflightContent(db: SupabaseClient, ws: string, c: Content): Promise<Preflight & { note: string }> {
  const now = c.now ?? new Date();
  const base = await backingFor(db, ws, { channel: "email", origin: "human", subjectId: "", to: "", text: "" }, now);
  const backing = { amounts: [...base.amounts, ...c.backing?.amounts ?? []], texts: [...base.texts, ...c.backing?.texts ?? []] };
  const findings = [...checkContent(c.text, { origin: "human", backing, trustedHosts: appHosts() }), ...c.findings ?? []];
  let note = "";
  if (c.review && !findings.some((f) => f.severity === "hard")) {
    const review = await c.review(c.text).catch((): Review => ({ status: "indisponivel", issues: [] }));
    note = reviewNote(review);
    findings.push(...review.issues.map((i) => finding("revisao_ia", "soft", `${i.excerpt} (${i.reason})`)));
  }
  const action = { channel: c.channel, origin: "human" as const, subjectId: c.subjectId, to: "", text: c.text };
  return { ...await judge(db, ws, action, findings, now), note };
}

type Subject = Omit<Action, "channel"> & { channel: Channel | ContentChannel };
/** Veredito, registro e liberação: comum a mensagens e a conteúdo publicado. */
async function judge(db: SupabaseClient, ws: string, a: Subject, findings: Finding[], now: Date): Promise<Preflight> {
  let result = verdict(findings, a.origin);
  const ok = (): Preflight => ({ allowed: true, result: "APROVADO", findings, reason: "" });
  const hash = sha256(`${a.to}\n${a.text}`);
  const hard = findings.some((f) => f.severity === "hard");
  const where = () => db.from("quality_findings").select("id,status,attempts,findings").eq("workspace_id", ws)
    .eq("channel", a.channel).eq("subject_id", a.subjectId).eq("content_hash", hash).maybeSingle();
  const found = await where();
  const stored = !found.error;
  if (found.error && !missingTable(found.error)) console.error("quality_findings", found.error.message);
  const row = (found.data ?? null) as Row | null;
  // "Manter retido" vale para este texto, mesmo que a regra já não apareça.
  const dismissed = row?.status === "dismissed";
  if (!findings.length && !dismissed) return ok();
  // Liberação do proprietário: vale para este texto, este destinatário e estas regras. Nunca para regra crítica.
  if (!hard && !dismissed && row?.status === "released" && findings.every((f) => row.findings.some((r) => r.rule === f.rule))) return ok();

  const attempts = (row?.attempts ?? 0) + 1;
  if (result !== "APROVADO" && result !== "BLOQUEADO" && attempts >= MAX_ATTEMPTS) result = "REVISAO_HUMANA";
  if (stored && !dismissed) {
    try {
      await record(db, ws, a, { hash, result, findings, hard, attempts, id: row?.id, now });
    } catch (e) {
      console.error("registro do fiscal", e instanceof Error ? e.message : e);
    }
  }
  if (dismissed) return { allowed: false, result: "BLOQUEADO", findings, reason: `${REFUSED}: o proprietário decidiu manter este envio retido.` };
  if (result === "APROVADO") return ok();
  const why = findings.map((f) => `${RULES[f.rule][0]}${f.evidence ? ` (${f.evidence})` : ""}. ${f.fix}`).join(" ");
  const limit = attempts >= MAX_ATTEMPTS && !hard ? ` (${EXHAUSTED})` : "";
  return { allowed: false, result, findings, reason: `${hard ? REFUSED : HELD}${limit}: ${why}`.slice(0, 300) };
}

async function record(db: SupabaseClient, ws: string, a: Subject,
  r: { hash: string; result: Result; findings: Finding[]; hard: boolean; attempts: number; id?: string; now: Date }) {
  const held = r.result !== "APROVADO";
  const values = {
    origin: a.origin, result: r.result, severity: r.hard ? "hard" : "soft", findings: r.findings,
    status: held ? "open" : "warned", attempts: r.attempts, decided_by: null, decided_at: null,
  };
  if (r.id) {
    must(await db.from("quality_findings").update(values).eq("workspace_id", ws).eq("id", r.id));
    return;
  }
  const saved = await db.from("quality_findings").insert({
    ...values, workspace_id: ws, channel: a.channel, subject_id: a.subjectId, content_hash: r.hash,
  });
  if (saved.error) {
    if (saved.error.code === "23505") return;
    throw new Error(saved.error.message);
  }
  if (!held) return;
  // Avisa o responsável uma vez por item retido.
  const task = await db.from("tasks").insert({
    workspace_id: ws, kind: "quality_review", opportunity_id: a.opportunityId ?? null,
    title: "Revisar envio retido pelo fiscal de qualidade (Configurações > Qualidade)",
    dedupe_key: taskKey(a.subjectId, r.hash), due_at: r.now.toISOString(),
  });
  if (task.error && task.error.code !== "23505") throw new Error(task.error.message);
}

/** Aviso para a tela quando a mensagem de uma pessoa saiu com ressalvas. */
export async function warningFor(db: SupabaseClient, ws: string, channel: Channel, subjectId: string): Promise<string> {
  const { data } = await db.from("quality_findings").select("findings").eq("workspace_id", ws).eq("channel", channel)
    .eq("subject_id", subjectId).eq("status", "warned").limit(1);
  const rules = ((data?.[0]?.findings ?? []) as Finding[]).map((f) => RULES[f.rule][0].toLowerCase());
  return rules.length ? ` Atenção, revise: ${rules.join(", ")}.` : "";
}

/** Decisão do proprietário (o papel é conferido por quem chama). Regra crítica não se libera. */
export async function decide(db: SupabaseClient, ws: string, id: string, userId: string, decision: "released" | "dismissed") {
  let q = db.from("quality_findings").update({ status: decision, decided_by: userId, decided_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", id).eq("status", "open");
  if (decision === "released") q = q.eq("severity", "soft");
  const rows = must(await q.select("id,subject_id,content_hash")) as { subject_id: string; content_hash: string }[];
  if (!rows.length) return false;
  must(await db.from("tasks").update({ done_at: new Date().toISOString() }).eq("workspace_id", ws)
    .eq("dedupe_key", taskKey(rows[0].subject_id, rows[0].content_hash)));
  must(await db.from("audit_log").insert({
    workspace_id: ws, actor_id: userId, action: decision === "released" ? "quality_release" : "quality_dismiss",
    entity: "quality_findings", entity_id: id, detail: {},
  }));
  return true;
}
