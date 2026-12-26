/**
 * Avaliações do Perfil da Empresa no Google pela API oficial (mybusiness v4: accounts.locations.reviews list e updateReply).
 * A leitura alimenta a mesma caixa de feedback; a resposta só sai com ALLOW_LIVE_REVIEW_REPLIES e autorização
 * presa ao texto, e só conta como publicada quando o Google confirma. Exige cliente service_role.
 * Texto e autor vêm de terceiros: são dados, nunca instrução.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueue, type Job } from "@/lib/jobs";
import { sha256 } from "@/lib/crypto";
import { flag } from "@/lib/env";
import { today } from "@/lib/format";
import { json, ProviderError, type Fetch } from "@/modules/ads/http";
import { get } from "@/modules/connectors/google";
import { clientFromEnv } from "@/modules/connectors/jobs";
import { accessToken, getConnector, type Connector, type Deps as ConnectorDeps, type Resource } from "@/modules/connectors/service";
import { definitelyRefused, errorText, loadDelivery, move, NEEDS_0060, record, type Delivery } from "@/modules/marketing/deliveries";
import { assertNotStopped } from "@/modules/maintenance/emergency";
import { classifyFeedback, replyProblem } from "./rules";
import { addFeedback, loadFeedback, revokeTestimonials } from "./service";

export const REVIEWS_API = "https://mybusiness.googleapis.com/v4";
export const liveReplies = () => flag("ALLOW_LIVE_REVIEW_REPLIES");
const REVIEW_NAME = /^accounts\/[\w-]+\/locations\/[\w-]+\/reviews\/[\w-]+$/;
const PAGES = 5;
const NO_TEXT = "(avaliação sem texto)";
const STARS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
const APPROVAL_MS = 24 * 3_600_000;

export type Review = {
  name: string; reviewId: string; starRating?: string; comment?: string; createTime: string; updateTime?: string;
  reviewer?: { displayName?: string; isAnonymous?: boolean };
  reviewReply?: { comment?: string; reviewReplyState?: string };
};
type ReviewPage = { reviews?: Review[]; nextPageToken?: string };

const bodyOf = (r: Review) => (r.comment ?? "").trim().slice(0, 4000) || NO_TEXT;
const listPage = (f: Fetch, token: string, location: string, pageToken = "") =>
  get<ReviewPage>(f, token, `${REVIEWS_API}/${location}/reviews`, { pageSize: "50", orderBy: "updateTime desc", pageToken });

async function save(db: SupabaseClient, ws: string, r: Review, zone: string, day: string) {
  const rating = STARS[r.starRating ?? ""] ?? null, body = bodyOf(r);
  const dedupeKey = sha256(["google_business", r.reviewId].join("|"));
  const found = await db.from("feedback_items").select("id,body,rating,status,classified_by,external_ref").eq("workspace_id", ws).eq("dedupe_key", dedupeKey).maybeSingle();
  if (found.error) throw new Error(found.error.message);
  const old = found.data as { id: string; body: string; rating: number | null; status: string; classified_by: string; external_ref: string | null } | null;
  if (!old) {
    const received = today(zone, new Date(r.createTime));
    const res = await addFeedback(db, ws, null, {
      source: "google_business", received_on: received > day ? day : received, rating, body,
      author: r.reviewer?.isAnonymous ? null : r.reviewer?.displayName?.slice(0, 160) ?? null, external_ref: r.name,
    }, "api", day, r.reviewId);
    if ("error" in res) throw new Error(res.error);
    return "id" in res ? 1 : 0;
  }
  // Conteúdo apagado a pedido nunca volta pela sincronização.
  if (old.status === "removed") return 0;
  const changed = old.body !== body || old.rating !== rating;
  if (!changed && old.external_ref === r.name) return 0;
  // O trecho liberado para o site pode não existir mais no texto novo.
  if (changed) await revokeTestimonials(db, ws, [old.id]);
  const { error } = await db.from("feedback_items").update({
    external_ref: r.name, body, rating, ...(changed && old.classified_by === "rules" ? classifyFeedback(body, rating) : {}),
  }).eq("workspace_id", ws).eq("id", old.id).neq("status", "removed");
  if (error) throw new Error(error.message);
  return 0;
}

/**
 * Lê um local selecionado, da alteração mais nova até a marca anterior. A marca só avança depois de a
 * varredura terminar; o que passar do limite de páginas continua na próxima execução. Exclusões no
 * Google não são detectadas por esta leitura.
 */
export async function syncReviews(db: SupabaseClient, conn: Connector, resource: Resource, token: string, deps: ConnectorDeps) {
  const ws = conn.workspace_id;
  const zone = ((await db.from("workspaces").select("timezone").eq("id", ws).maybeSingle()).data as { timezone?: string } | null)?.timezone
    || "America/Sao_Paulo";
  const day = today(zone, deps.now ?? new Date());
  const cursor = (resource.cursor ?? {}) as { watermark?: string; pageToken?: string; pending?: string };
  const { watermark } = cursor;
  let { pageToken = "", pending = watermark ?? "" } = cursor;
  const saveCursor = async (value: object) => {
    const { error } = await db.from("connector_resources").update({ cursor: value }).eq("workspace_id", ws).eq("id", resource.id);
    if (error) throw new Error(error.message);
  };
  let added = 0;
  for (let i = 0; i < PAGES; i++) {
    let res: ReviewPage;
    try {
      res = await listPage(deps.fetch, token, resource.external_id, pageToken);
    } catch (e) {
      // Marcador de página vencido: recomeça do topo na próxima execução.
      if (pageToken && e instanceof ProviderError && e.status === 400) await saveCursor({ watermark });
      throw e;
    }
    let reachedKnown = false;
    for (const r of res.reviews ?? []) {
      const at = r.updateTime ?? r.createTime;
      if (watermark && Date.parse(at) < Date.parse(watermark)) { reachedKnown = true; break; }
      if (!pending || Date.parse(at) > Date.parse(pending)) pending = at;
      added += await save(db, ws, r, zone, day);
    }
    pageToken = res.nextPageToken ?? "";
    if (reachedKnown || !pageToken) {
      await saveCursor(pending ? { watermark: pending } : {});
      return added;
    }
    await saveCursor({ watermark, pageToken, pending });
  }
  return added;
}

// ---------------------------------------------------------------- resposta pública por API
export type ReplyDeps = ConnectorDeps;
export const replyDeps = (): ReplyDeps => ({ fetch, client: clientFromEnv() });

type ReplyRow = { id: string; feedback_id: string; body: string; status: string; approved_hash: string | null };
const loadReplyRow = async (db: SupabaseClient, ws: string, id: string) => {
  const { data, error } = await db.from("feedback_replies").select("id,feedback_id,body,status,approved_hash").eq("workspace_id", ws).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as ReplyRow | null;
};

/** Tudo o que precisa continuar valendo no instante do envio. */
async function replyContext(db: SupabaseClient, ws: string, replyId: string) {
  const reply = await loadReplyRow(db, ws, replyId);
  if (reply?.status !== "approved" || reply.approved_hash !== sha256(reply.body)) return { error: "Só a resposta aprovada, sem alterações, é enviada." };
  const f = await loadFeedback(db, ws, reply.feedback_id);
  if (!f || f.status === "removed" || f.source !== "google_business") return { error: "A avaliação não está mais disponível." };
  const problem = replyProblem(reply.body, f.author_label);
  if (problem) return { error: problem };
  const ref = await db.from("feedback_items").select("external_ref").eq("workspace_id", ws).eq("id", f.id).maybeSingle();
  const name = (ref.data as { external_ref: string | null } | null)?.external_ref ?? "";
  if (!REVIEW_NAME.test(name)) return { error: "Esta avaliação não veio da API do Google: responda manualmente." };
  const location = name.slice(0, name.indexOf("/reviews/"));
  const res = await db.from("connector_resources").select("connection_id").eq("workspace_id", ws).eq("kind", "location").eq("external_id", location).limit(1);
  if (res.error) throw new Error(res.error.message);
  const connectionId = (res.data as { connection_id: string }[])[0]?.connection_id;
  const conn = connectionId ? await getConnector(db, ws, connectionId) : null;
  if (conn?.status !== "connected" || conn.provider !== "google_business") return { error: "O local desta avaliação não está conectado." };
  // Texto e avaliação fixados: qualquer mudança exige nova autorização.
  return { reply, feedback: f, name, conn, hash: sha256(JSON.stringify([reply.body, name, f.body, f.rating])) };
}

/** Autorização de envio de uma resposta já aprovada. O envio roda no job `reputation.reply`. */
export async function approveReplyForApi(db: SupabaseClient, ws: string, userId: string, replyId: string, now = new Date()) {
  if (!liveReplies()) return { error: "Resposta por API desligada (ALLOW_LIVE_REVIEW_REPLIES). Publique manualmente e registre." };
  const c = await replyContext(db, ws, replyId);
  if ("error" in c) return { error: c.error! };
  const { data, error } = await db.from("social_deliveries").insert({
    workspace_id: ws, reply_id: replyId, connection_id: c.conn.id, target_id: c.name, payload_hash: c.hash,
    approved_by: userId, approved_at: now.toISOString(), expires_at: new Date(now.getTime() + APPROVAL_MS).toISOString(),
  }).select("id").single();
  if (error) {
    if (error.code === "23505") return { error: "Esta resposta já tem um envio autorizado ou concluído." };
    if (error.code === "42P01" || error.code === "PGRST205") return { error: NEEDS_0060 };
    throw new Error(error.message);
  }
  const id = (data as { id: string }).id;
  await enqueue(db, { workspaceId: ws, kind: "reputation.reply", payload: { deliveryId: id }, dedupeKey: `reputation.reply:${id}` });
  return { id };
}

const sameText = (a?: string, b?: string) => (a ?? "").replace(/\r\n/g, "\n").trim() === (b ?? "").replace(/\r\n/g, "\n").trim();

/** Aplica o estado que o Google informou. Sem estado "APPROVED" nada é dado como publicado. */
async function settle(db: SupabaseClient, d: Delivery, state: string | undefined, now: Date) {
  if (state === "REJECTED") return record(db, d, { state: "rejected", remote_id: d.target_id, error: "O Google recusou a resposta." });
  if (state !== "APPROVED") return record(db, d, { state: "pending_review", remote_id: d.target_id, error: null });
  await record(db, d, { state: "published", remote_id: d.target_id, error: null });
  const { error } = await db.from("feedback_replies").update({ status: "published", published_by: d.approved_by, published_at: now.toISOString() })
    .eq("workspace_id", d.workspace_id).eq("id", d.reply_id!).eq("status", "approved");
  if (error) throw new Error(error.message);
}

export async function runReply(job: Pick<Job, "payload" | "workspace_id">, db: SupabaseClient, deps: ReplyDeps = replyDeps()) {
  const now = deps.now ?? new Date();
  const d = await loadDelivery(db, job.workspace_id!, String(job.payload.deliveryId));
  if (!d?.reply_id) return;
  // Confirmada antes, mas a resposta não foi atualizada (queda no meio): só repara o registro local.
  if (d.state === "published") return settle(db, d, "APPROVED", now);
  if (d.state === "sending") return void await move(db, d, ["sending"], { state: "uncertain", error: "O envio foi interrompido sem resposta." });
  if (d.state !== "approved") return;
  await assertNotStopped(db, d.workspace_id, "integrations");
  const fail = (from: "approved" | "sending", error: string) => move(db, d, [from], { state: "failed", error }).then(() => undefined);
  const check = async () => {
    if (!liveReplies()) return { error: "Resposta por API desligada (ALLOW_LIVE_REVIEW_REPLIES)." };
    if (Date.parse(d.expires_at) < now.getTime()) return { error: "A autorização venceu. Autorize de novo." };
    const c = await replyContext(db, d.workspace_id, d.reply_id!);
    if ("error" in c) return { error: c.error! };
    return c.hash === d.payload_hash && c.conn.id === d.connection_id && c.name === d.target_id
      ? c : { error: "A resposta ou a avaliação mudou depois da autorização. Autorize de novo." };
  };
  const first = await check();
  if ("error" in first) return fail("approved", first.error!);
  const token = await accessToken(db, first.conn, deps);
  // updateReply sobrescreve: confere antes o que já está no Google. (Leitura; falha repete o job.)
  const remote = await get<Review>(deps.fetch, token, `${REVIEWS_API}/${first.name}`);
  if (remote.reviewReply?.comment && !sameText(remote.reviewReply.comment, first.reply.body)) {
    return fail("approved", "Já existe outra resposta no Google. Ela não foi sobrescrita.");
  }
  if (bodyOf(remote) !== first.feedback.body || (STARS[remote.starRating ?? ""] ?? null) !== first.feedback.rating) {
    return fail("approved", "A avaliação mudou no Google. Sincronize e autorize de novo.");
  }
  if (!await move(db, d, ["approved"], { state: "sending", attempted_at: now.toISOString() })) return;

  let last: Awaited<ReturnType<typeof check>>;
  try {
    await assertNotStopped(db, d.workspace_id, "integrations");
    last = await check();
  } catch (e) {
    await move(db, d, ["sending"], { state: "approved" });
    throw e;
  }
  if ("error" in last) return fail("sending", last.error!);
  // A entrega ainda é desta execução? Se outra a declarou incerta, não envia.
  if (!await move(db, d, ["sending"], { attempted_at: now.toISOString() })) return;

  let sent: { comment?: string; reviewReplyState?: string } | null;
  try {
    sent = await json<{ comment?: string; reviewReplyState?: string }>(deps.fetch, `${REVIEWS_API}/${last.name}/reply`, {
      method: "PUT", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ comment: last.reply.body }),
    });
  } catch (e) {
    // Não lança: o resultado incerto é conferido por leitura, nunca reenviado sozinho.
    return void await move(db, d, ["sending"], { state: definitelyRefused(e) ? "failed" : "uncertain", error: errorText(e) });
  }
  if (!sameText(sent?.comment, last.reply.body)) return void await move(db, d, ["sending"], { state: "uncertain", error: "O Google não confirmou o texto enviado." });
  await settle(db, d, sent!.reviewReplyState, now);
}

/** Consulta o estado no Google (incerto, em análise). Só leitura. */
export async function checkReply(db: SupabaseClient, ws: string, deliveryId: string, deps: ReplyDeps = replyDeps()) {
  const d = await loadDelivery(db, ws, deliveryId);
  if (!d?.reply_id || !["uncertain", "pending_review"].includes(d.state)) return { error: "Não há envio a conferir." };
  const reply = await loadReplyRow(db, ws, d.reply_id);
  const conn = await getConnector(db, ws, d.connection_id);
  if (!reply || conn?.status !== "connected") return { error: "Reconecte o perfil usado no envio." };
  try {
    const token = await accessToken(db, conn, deps);
    const location = d.target_id.slice(0, d.target_id.indexOf("/reviews/"));
    // Só a listagem traz o estado de moderação da resposta.
    let found: Review | undefined, page = "";
    for (let i = 0; i < PAGES && !found; i++) {
      const r = await listPage(deps.fetch, token, location, page);
      found = r.reviews?.find((x) => x.name === d.target_id);
      if (!(page = r.nextPageToken ?? "")) break;
    }
    if (!found) return { error: "Avaliação não encontrada nas leituras recentes. Confira no Perfil da Empresa." };
    if (!sameText(found.reviewReply?.comment, reply.body)) return { error: "A resposta não aparece no Google. Confira lá antes de encerrar como não publicada." };
    await settle(db, d, found.reviewReply!.reviewReplyState, deps.now ?? new Date());
    return { ok: true as const };
  } catch (e) {
    return { error: errorText(e) };
  }
}
