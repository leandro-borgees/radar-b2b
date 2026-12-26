import type { SupabaseClient } from "@supabase/supabase-js";
import { flag } from "@/lib/env";
import { resolveConnection, type AccountOrigin } from "./account";
import { conversionBlock } from "./consent";
import { assertNotStopped } from "@/modules/maintenance/emergency";
import { getConnection, googleAuth, metaToken } from "./connections";
import { googleIngest, metaEvent, withinWindow, type Event, type Provider } from "./conversion-payloads";
import { json, ProviderError, type Fetch } from "./http";
import { metaUrl } from "./meta";

type Row = Event & { id: string; workspace_id: string; opportunity_id: string; provider: Provider; status: string; sent_at: string | null };
const UNCERTAIN = "Resultado incerto; não reenviado para evitar duplicidade. Confira no Gerenciador de Eventos.";
const DATA_MANAGER = "https://datamanager.googleapis.com/v1";

/** Conta presa ao evento; sem ela, resolve pela origem. Indisponível = esperar, sem trocar de conta. */
async function connectionFor(db: SupabaseClient, row: Row) {
  let conn = row.payload.connectionId ? await getConnection(db, row.workspace_id, row.payload.connectionId) : null;
  if (!row.payload.connectionId) {
    const opp = await db.from("opportunities").select("attributed_origin").eq("workspace_id", row.workspace_id)
      .eq("id", row.opportunity_id).maybeSingle();
    if (opp.error) throw new Error(opp.error.message);
    const found = await resolveConnection(db, row.workspace_id, row.provider, opp.data?.attributed_origin as AccountOrigin);
    if (!found.conn) return { conn: null, reason: found.reason };
    conn = found.conn;
    row.payload = { ...row.payload, connectionId: conn.id };
  }
  return conn?.status === "connected" ? { conn, reason: "" }
    : { conn: null, reason: "Aguardando conexão ativa com o provedor." };
}
async function patch(db: SupabaseClient, row: Row, values: Record<string, unknown>) {
  const { error } = await db.from("conversion_events").update(values).eq("workspace_id", row.workspace_id).eq("id", row.id);
  if (error) throw new Error(error.message);
}

/** Envio real somente com ALLOW_LIVE_CONVERSIONS=true. "accepted" = recebido pelo provedor, não atribuído. */
export async function sendConversion(db: SupabaseClient, workspaceId: string, id: string, f: Fetch = fetch) {
  const { data, error } = await db.from("conversion_events").select("*")
    .eq("workspace_id", workspaceId).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as Row | null;
  if (!row || row.status !== "pending") return;
  // Conferido no instante do envio: a pessoa pode ter saído depois de o evento entrar na fila.
  if (!row.payload.requestId && !row.payload.attemptedAt) {
    const refused = await conversionBlock(db, workspaceId, row.opportunity_id);
    if (refused) {
      await patch(db, row, { status: "skipped", detail: refused });
      return;
    }
  }
  if (!flag("ALLOW_LIVE_CONVERSIONS")) {
    await patch(db, row, { detail: "SIMULAÇÃO: envio real desligado; nada foi enviado." });
    return;
  }
  if (row.payload.requestId) return checkGoogleStatus(db, row, f);
  // A Meta não deduplica mensagens comerciais: tentativa sem resposta clara nunca é reenviada.
  if (row.payload.attemptedAt) {
    await patch(db, row, { detail: UNCERTAIN });
    return;
  }
  if (!withinWindow(row.provider, row.occurred_at)) {
    await patch(db, row, { status: "skipped", detail: "Fora da janela de envio do provedor." });
    return;
  }
  const { conn, reason } = await connectionFor(db, row);
  if (!conn) {
    await patch(db, row, { detail: reason, sent_at: new Date().toISOString() });
    return;
  }
  let attempted = false;
  try {
    if (row.provider === "google") {
      const actionId = conn.config[row.kind === "sale_won" ? "saleActionId" : "qualifiedActionId"];
      if (!actionId) throw new Error("Configure o ID da ação de conversão na conexão.");
      const auth = await googleAuth(db, conn, f);
      await assertNotStopped(db, workspaceId, "ads");
      const res = await json<{ requestId?: string }>(f, `${DATA_MANAGER}/events:ingest`, {
        method: "POST",
        headers: { authorization: `Bearer ${auth.accessToken}`, "content-type": "application/json" },
        body: JSON.stringify(googleIngest(row, {
          customerId: conn.external_account_id, loginCustomerId: conn.config.loginCustomerId, conversionActionId: actionId,
        })),
      });
      if (!res.requestId) throw new Error("Resposta sem requestId.");
      await patch(db, row, {
        payload: { ...row.payload, requestId: res.requestId }, sent_at: new Date().toISOString(),
        detail: "Enviado; aguardando processamento do Google.",
      });
    } else {
      const ctwa = row.payload.identifier?.type === "ctwa_clid";
      const dataset = ctwa ? conn.config.whatsappDatasetId : conn.config.datasetId;
      if (!dataset) throw new Error("Configure o ID do conjunto de dados (dataset) na conexão.");
      const event = metaEvent(row, conn.config.wabaId);
      const token = await metaToken(db, conn);
      // Antes da marca: retido aqui continua reenviável, sem virar "incerto".
      await assertNotStopped(db, workspaceId, "ads");
      // Marca condicional: dois workers nunca enviam o mesmo evento.
      const mark = await db.from("conversion_events").update({ payload: { ...row.payload, attemptedAt: new Date().toISOString() } })
        .eq("workspace_id", workspaceId).eq("id", row.id).is("payload->>attemptedAt", null).select("id");
      if (mark.error) throw new Error(mark.error.message);
      if (!mark.data?.length) return;
      attempted = true;
      const res = await json<{ events_received?: number }>(f, metaUrl(`${encodeURIComponent(dataset)}/events`), {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ data: [event] }),
      });
      if (res.events_received !== 1) throw new Error("A Meta não confirmou o recebimento.");
      await patch(db, row, {
        status: "accepted", sent_at: new Date().toISOString(),
        detail: "Aceito pela Meta. Aceite não significa conversão atribuída.",
      });
    }
  } catch (e) {
    // 400 é recusa do conteúdo; demais erros são repetidos pelo job com o mesmo event_id.
    if (e instanceof ProviderError && e.status === 400) {
      await patch(db, row, { status: "rejected", detail: e.message, sent_at: new Date().toISOString() });
      return;
    }
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    const sent_at = new Date().toISOString();
    if (e instanceof ProviderError && (e.status === 401 || e.status === 403)) {
      // Recusado antes de processar: pode ser reenviado depois que a conexão for corrigida.
      const { error: failed } = await db.from("connections").update({ status: "error", last_error: message })
        .eq("workspace_id", workspaceId).eq("id", conn.id);
      if (failed) throw new Error(failed.message);
      await patch(db, row, { payload: row.payload, detail: message, sent_at });
      return;
    }
    if (attempted) {
      await patch(db, row, { detail: `${UNCERTAIN} ${message}`.slice(0, 500), sent_at });
      return;
    }
    await patch(db, row, { detail: message, sent_at });
    throw e;
  }
}

async function checkGoogleStatus(db: SupabaseClient, row: Row, f: Fetch) {
  const { conn, reason } = await connectionFor(db, row);
  if (!conn) throw new Error(reason);
  const auth = await googleAuth(db, conn, f);
  const res = await json<{ requestStatusPerDestination?: { requestStatus?: string; errorInfo?: unknown }[] }>(f,
    `${DATA_MANAGER}/requestStatus:retrieve?requestId=${encodeURIComponent(row.payload.requestId!)}`,
    { headers: { authorization: `Bearer ${auth.accessToken}` } });
  const s = res.requestStatusPerDestination?.[0];
  if (s?.requestStatus === "SUCCESS") {
    await patch(db, row, { status: "accepted", detail: "Aceito pelo Google. Aceite não significa conversão atribuída." });
  } else if (s?.requestStatus === "FAILED" || s?.requestStatus === "PARTIAL_SUCCESS") {
    await patch(db, row, { status: "rejected", detail: JSON.stringify(s.errorInfo ?? s.requestStatus).slice(0, 500) });
  } else {
    await patch(db, row, { sent_at: new Date().toISOString() });
  }
}
