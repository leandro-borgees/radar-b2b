/** Cria as duas operações descartáveis e os auxiliares usados pelos cenários. */
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { sha256 } from "@/lib/crypto";
import { DEFAULT_STAGES } from "@/modules/crm/types";
import type { Role } from "@/lib/roles";
import { POST as webhookPost } from "@/app/api/webhooks/whatsapp/route";
import { admin, createUser, must, register, rows, wrote, type User } from "./e2e-lib";

export type Op = {
  key: "a" | "b"; runId: string; orgId: string; ws: string; slug: string; timezone: string;
  rules: Record<string, number>; partnerId: string; phoneNumberId: string; u: Record<string, User>;
};

export const PDF = new TextEncoder().encode("%PDF-1.4\n% arquivo descartavel do e2e\n%%EOF\n");
export const phone = () => `55119${randomInt(10_000_000, 99_999_999)}`;
export const digits = () => `99${randomInt(100_000_000, 999_999_999)}${randomInt(1000, 9999)}`;
export const isoIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

export async function setupOp(runId: string, key: "a" | "b", roles: [string, Role][]): Promise<Op> {
  const orgId = randomUUID(), ws = randomUUID(), slug = `${runId}-${key}`;
  await register(runId, "organization", orgId);
  await must(admin.from("organizations").insert({ id: orgId, name: `E2E ${slug}` }));
  await register(runId, "workspace", ws);
  const workspace = await must<{ timezone: string; commercial_rules: Record<string, number> }>(admin.from("workspaces")
    .insert({ id: ws, organization_id: orgId, name: `E2E ${slug}`, slug, brand: { name: `Marca ${key} ${runId}`, whatsapp: phone() } })
    .select("timezone,commercial_rules").single());
  await must(admin.from("funnel_stages").insert(DEFAULT_STAGES.map((s, i) => ({ ...s, position: i + 1, workspace_id: ws }))));
  const partner = await must(admin.from("partners").insert({ workspace_id: ws, name: `Parceira ${key} ${runId}` }).select("id").single());

  const u: Record<string, User> = {};
  for (const [label, role] of roles) {
    u[label] = await createUser(runId, `${key}-${label.toLowerCase()}`);
    let partnerId: string | null = null;
    if (role === "partner") {
      partnerId = label === "partner" ? partner.id
        : (await must(admin.from("partners").insert({ workspace_id: ws, name: `Outra parceira ${runId}` }).select("id").single())).id;
    }
    await must(admin.from("memberships").insert({ workspace_id: ws, user_id: u[label].id, role, partner_id: partnerId }));
  }

  // Canal fictício sem token (o webhook só aceita conexão verificada pelo servidor). Nada é enviado.
  const phoneNumberId = digits();
  await wrote(admin.from("connections").insert({
    workspace_id: ws, provider: "whatsapp", external_account_id: phoneNumberId, display_name: "WhatsApp E2E", status: "connected",
  }).select("id"));

  for (const [kind, category] of [["briefing_ack", "utility"], ["proposal_followup", "utility"], ["reactivation", "marketing"]]) {
    const template = await wrote(u.owner.db.from("message_templates").insert({
      workspace_id: ws, name: `e2e_${kind}`, kind: "provider_template", category, body: "Olá {{1}}",
      internal_approved_at: new Date().toISOString(), provider_status: "APPROVED",
    }).select("id"));
    // delay >= 24h: um worker ligado não encontra job vencido deste lote.
    await wrote(u.owner.db.from("automations").insert({
      workspace_id: ws, kind, template_id: template.id, delay_hours: 48, enabled: true,
    }).select("id"));
  }
  return {
    key, runId, orgId, ws, slug, timezone: workspace.timezone, rules: workspace.commercial_rules,
    partnerId: partner.id, phoneNumberId, u,
  };
}

/** Limite de taxa por telefone (submitQuote): registra o bucket para a limpeza. */
export const registerQuoteBucket = (op: Op, value: string) =>
  register(op.runId, "rate_bucket", `quote-phone:${op.ws}:${sha256(value)}`);

/** POST público com os cabeçalhos que as barreiras da rota exigem. IP fictício exclusivo do lote. */
export async function publicPost(
  op: Op, handler: (r: Request) => Promise<Response>, bucket: string, fields: Record<string, string>,
) {
  const ip = `${op.runId}-${op.key}`;
  await register(op.runId, "rate_bucket", `${bucket}:${sha256(ip)}`);
  const body = new URLSearchParams(fields).toString();
  return handler(new Request("http://e2e.localhost/api", {
    method: "POST", body,
    headers: {
      "content-type": "application/x-www-form-urlencoded", "content-length": String(Buffer.byteLength(body)),
      origin: "http://e2e.localhost", "x-forwarded-host": "e2e.localhost", "x-forwarded-for": ip,
    },
  }));
}

/** Payload fictício da Meta, assinado com um segredo gerado só para este processo. */
export async function inbound(phoneNumberId: string, from: string, text: string, id: string = `wamid.${randomUUID()}`, forge = false) {
  const secret = (process.env.WHATSAPP_APP_SECRET ||= randomUUID());
  const raw = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value: {
      metadata: { phone_number_id: phoneNumberId },
      contacts: [{ wa_id: from, profile: { name: "Cliente E2E" } }],
      messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }],
    } }] }],
  });
  const signature = `sha256=${createHmac("sha256", forge ? "errado" : secret).update(raw).digest("hex")}`;
  const response = await webhookPost(new Request("http://e2e.localhost/api/webhooks/whatsapp", {
    method: "POST", body: raw, headers: { "x-hub-signature-256": signature, "content-type": "application/json" },
  }));
  return { status: response.status, id };
}

export const oneRow = async <T = Record<string, unknown>>(table: string, filter: Record<string, string>, columns = "*") => {
  let q = admin.from(table).select(columns);
  for (const [k, v] of Object.entries(filter)) q = q.eq(k, v);
  const list = await rows<T>(q);
  if (list.length !== 1) throw new Error(`${table}: esperado 1 registro, vieram ${list.length}`);
  return list[0];
};
