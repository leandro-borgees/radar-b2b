/**
 * Link da proposta: criação (sempre com margem e validade conferidas), leitura e acompanhamento.
 * A coluna da versão fixa vem da migração 0035; sem ela o link segue a versão mais nova, como antes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { newToken, sha256 } from "@/lib/crypto";
import { today } from "@/lib/format";
import { zonedToIso } from "@/modules/crm/util";
import { must } from "@/modules/whatsapp/context";
import { startSequence } from "@/modules/whatsapp/sequences";
import { stopEnrollments } from "@/modules/cadence/service";
import { linkCheck } from "./proposal-check";

const noColumn = (e: { code?: string } | null) => !!e && ["42703", "PGRST204"].includes(e.code ?? "");

export async function insertLink(db: SupabaseClient, row: {
  workspace_id: string; quote_id: string; quote_version_id: string; token_hash: string; expires_at: string;
}) {
  const first = await db.from("proposal_links").insert(row);
  if (!noColumn(first.error)) return first;
  const { workspace_id, quote_id, token_hash, expires_at } = row;
  return db.from("proposal_links").insert({ workspace_id, quote_id, token_hash, expires_at });
}

export type Link = { workspace_id: string; quote_id: string; quote_version_id?: string | null; expires_at: string; revoked_at: string | null };

export async function readLink(db: SupabaseClient, token: string, ws?: string): Promise<Link | null> {
  const run = (cols: string) => {
    const q = db.from("proposal_links").select(cols).eq("token_hash", sha256(token));
    return (ws ? q.eq("workspace_id", ws) : q).maybeSingle();
  };
  let r = await run("workspace_id,quote_id,quote_version_id,expires_at,revoked_at");
  if (noColumn(r.error)) r = await run("workspace_id,quote_id,expires_at,revoked_at");
  return must(r) as unknown as Link | null;
}

/** Dura no máximo 15 dias e não passa da validade (versão já aprovada: só consulta, 15 dias). */
export async function issueLink(check: SupabaseClient, write: SupabaseClient, ws: string, quoteId: string, now = new Date()) {
  const r = await linkCheck(check, ws, quoteId, now);
  if (!r.ok) return { error: r.reason };
  const space = must(await check.from("workspaces").select("timezone").eq("id", ws).single()) as { timezone: string };
  const max = now.getTime() + 15 * 86400_000;
  const end = r.version.status === "approved" ? max : Date.parse(zonedToIso(`${r.validUntil}T23:59`, space.timezone)!) + 59_000;
  const token = newToken();
  const { error } = await insertLink(write, {
    workspace_id: ws, quote_id: quoteId, quote_version_id: r.version.id, token_hash: sha256(token),
    expires_at: new Date(Math.min(max, end)).toISOString(),
  });
  return error ? { error: error.message } : { token, versionId: r.version.id, status: r.version.status };
}

/** Acompanhamento por versão: a nova versão encerra o anterior; a mesma versão nunca reinicia. */
export async function followProposal(admin: SupabaseClient, ws: string, o: {
  contactId: string; opportunityId: string; quoteId: string; versionId: string;
}) {
  const key = `proposal:${o.quoteId}:${o.versionId}`;
  const open = must(await admin.from("sequences").select("id,dedupe_key").eq("workspace_id", ws)
    .eq("opportunity_id", o.opportunityId).in("status", ["active", "paused"])) as { id: string; dedupe_key: string }[];
  // Proposta enviada por e-mail já está numa cadência: não abre um segundo acompanhamento.
  const mailed = must(await admin.from("cadence_enrollments").select("id,dedupe_key").eq("workspace_id", ws)
    .eq("opportunity_id", o.opportunityId).in("status", ["active", "paused"])) as { id: string; dedupe_key: string }[];
  if (mailed.some((e) => e.dedupe_key === key)) return;
  for (const e of mailed.filter((e) => e.dedupe_key.startsWith(`proposal:${o.quoteId}:`))) {
    await stopEnrollments(admin, ws, { id: e.id }, "Nova versão da proposta");
  }
  // Sequência antiga, sem versão na chave, continua valendo: não abre uma segunda.
  if (open.some((s) => s.dedupe_key === `proposal:${o.quoteId}`)) return;
  for (const s of open.filter((s) => s.dedupe_key.startsWith(`proposal:${o.quoteId}:`) && s.dedupe_key !== key)) {
    must(await admin.from("sequences").update({ status: "stopped", stop_reason: "Nova versão da proposta", next_at: null })
      .eq("workspace_id", ws).eq("id", s.id));
  }
  await startSequence(admin, ws, { contactId: o.contactId, opportunityId: o.opportunityId, automationKind: "proposal_followup", dedupeKey: key });
}

/** Motivo para encerrar o acompanhamento agora, conferido na hora de cada passo; null segue. */
export async function followUpStop(db: SupabaseClient, ws: string, o: {
  dedupeKey: string; contactId: string; now?: Date;
}): Promise<string | null> {
  const [, quoteId, versionId] = /^proposal:([0-9a-f-]{36})(?::([0-9a-f-]{36}))?$/.exec(o.dedupeKey) ?? [];
  if (!quoteId) return null;
  const now = o.now ?? new Date();
  const shown = (must(await db.from("quote_versions").select("id,status,valid_until").eq("workspace_id", ws).eq("quote_id", quoteId)
    .in("status", ["published", "approved", "changes_requested"]).order("version", { ascending: false }).limit(1)) as
    { id: string; status: string; valid_until: string | Date }[])[0];
  if (!shown) return "Proposta indisponível";
  if (versionId && shown.id !== versionId) return "Há versão mais nova da proposta";
  if (shown.status !== "published") return "Proposta já respondida";
  const space = must(await db.from("workspaces").select("timezone").eq("id", ws).single()) as { timezone: string };
  if (new Date(shown.valid_until).toISOString().slice(0, 10) < today(space.timezone, now)) return "Proposta vencida";
  const live = (must(await db.from("proposal_links").select("created_at").eq("workspace_id", ws).eq("quote_id", quoteId)
    .is("revoked_at", null).gt("expires_at", now.toISOString()).order("created_at", { ascending: false }).limit(1)) as
    { created_at: string | Date }[])[0];
  if (!live) return "Link da proposta expirado ou revogado";
  // Escreveu depois de receber o link: a conversa segue, o acompanhamento não.
  const replied = o.contactId ? must(await db.from("conversations").select("id").eq("workspace_id", ws).eq("contact_id", o.contactId)
    .gt("last_inbound_at", new Date(live.created_at).toISOString()).limit(1)) as unknown[] : [];
  return replied.length ? "Contato respondeu" : null;
}
