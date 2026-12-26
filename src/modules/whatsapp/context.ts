import type { SupabaseClient } from "@supabase/supabase-js";
import { isWhatsApp } from "./conversations";
import { hasSuppression } from "@/modules/contacts/suppression";
import { isProtected } from "@/modules/crm/service";
import { canonicalStage } from "@/modules/crm/stages";
import { DEFAULT_DAILY_LIMIT, NEGOTIATION_STAGES, evaluate, type Block, type Permission } from "./eligibility";

export function must<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

export type Template = {
  id: string; name: string; kind: "quick_reply" | "provider_template"; category: string; language: string;
  body: string; internal_approved_at: string | null; provider_status: string | null;
};
export const TEMPLATE_COLS = "id, name, kind, category, language, body, internal_approved_at, provider_status";

/** Contam para cadência e limite (inclui simulados, para a demonstração se comportar igual). */
const limitFrom = (rules: unknown) =>
  Number((rules as Record<string, number> | null)?.whatsapp_daily_limit) || DEFAULT_DAILY_LIMIT;
export async function dailyLimit(admin: SupabaseClient, workspaceId: string) {
  const ws = must(await admin.from("workspaces").select("commercial_rules").eq("id", workspaceId).single());
  return limitFrom(ws?.commercial_rules);
}
const SENT = ["queued", "recorded", "accepted", "sent", "delivered", "read"];

/** Junta os fatos atuais do banco e aplica evaluate(). Exige cliente admin e filtra por workspace. */
export async function checkEligibility(admin: SupabaseClient, workspaceId: string, o: {
  contactId: string; template: Template | null; automated: boolean; marketing: boolean;
  fromHour?: number; toHour?: number; excludeMessageId?: string; now?: Date;
}): Promise<Block | null> {
  const now = o.now ?? new Date();
  const contact = must(await admin.from("contacts").select("phone, company_id, whatsapp_permission, permission_at")
    .eq("workspace_id", workspaceId).eq("id", o.contactId).maybeSingle());
  if (!contact) return { reason: "Contato não encontrado.", temporary: false };
  if (!contact.phone) return { reason: "Contato sem telefone.", temporary: false };
  if (await hasSuppression(admin, workspaceId, "whatsapp", contact.phone as string)) return { reason: "Número na lista de supressão.", temporary: false };
  const ws = must(await admin.from("workspaces").select("timezone, commercial_rules").eq("id", workspaceId).maybeSingle());
  const conversations = (must(await admin.from("conversations").select("id, status, last_inbound_at, phone")
    .eq("workspace_id", workspaceId).eq("contact_id", o.contactId)) ?? []) as { id: string; status: string; last_inbound_at: string | null; phone: string }[];

  const marketing = o.marketing || o.template?.category === "marketing";
  let negotiating = false;
  if (marketing) {
    const stages = (must(await admin.from("funnel_stages").select("*").eq("workspace_id", workspaceId)) ?? []) as { id: string; name: string; key?: string | null }[];
    const ids = stages.filter((s) => NEGOTIATION_STAGES.includes(canonicalStage(s))).map((s) => s.id);
    const column = contact.company_id ? "company_id" : "contact_id";
    const open = must(await admin.from("opportunities").select("id").eq("workspace_id", workspaceId)
      .eq(column, contact.company_id ?? o.contactId).in("stage_id", ids).limit(1));
    negotiating = !!open?.length;
  }

  const since = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const automatedRows = conversations.length
    ? ((must(await admin.from("messages").select("id, created_at").eq("workspace_id", workspaceId)
        .in("conversation_id", conversations.map((c) => c.id)).in("status", SENT)
        .like("idempotency_key", "seq:%").gte("created_at", since(7 * 86400_000))) ?? []) as { id: string; created_at: string }[])
        .filter((m) => m.id !== o.excludeMessageId)
    : [];
  const sent = await admin.from("messages").select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId).eq("direction", "out").in("status", SENT).gte("created_at", since(86400_000));
  must(sent);

  const t = o.template;
  return evaluate({
    now, timeZone: (ws?.timezone as string) ?? "America/Sao_Paulo",
    permission: contact.whatsapp_permission as Permission, permissionAt: contact.permission_at,
    // Chat do site e e-mail não abrem a janela de 24 h do WhatsApp.
    lastInboundAt: conversations.filter((c) => isWhatsApp(c.phone)).map((c) => c.last_inbound_at).filter(Boolean).sort().at(-1) ?? null,
    template: t && { kind: t.kind, category: t.category, internalApproved: !!t.internal_approved_at, providerStatus: t.provider_status },
    automated: o.automated, marketing: o.marketing,
    protectedAccount: contact.company_id ? await isProtected(admin, workspaceId, contact.company_id) : false,
    negotiating, needsHuman: conversations.some((c) => c.status === "needs_human"),
    fromHour: o.fromHour ?? 9, toHour: o.toHour ?? 18,
    lastAutomatedAt: automatedRows.map((m) => m.created_at).sort().at(-1) ?? null,
    contactAutomated7d: automatedRows.length,
    // A própria mensagem já está na fila: não conta contra o limite dela.
    workspaceSent24h: Math.max(0, (sent.count ?? 0) - (o.excludeMessageId ? 1 : 0)),
    dailyLimit: limitFrom(ws?.commercial_rules),
  });
}
