import { adminClient } from "@/lib/supabase/admin";
import { recordLead } from "@/modules/ads/lead-intake";
import { googleLeadKey, parseGoogleLead, parseJson } from "@/modules/ads/leads";
import { safeEqual } from "@/modules/whatsapp/webhook";

/** Contrato do Google: 200 {}; erro em {"message"}; 4xx não é reenviado, 5xx é. */
const reply = (status: number, message?: string) => Response.json(message ? { message } : {}, { status });

export async function POST(request: Request, { params }: { params: Promise<{ connection: string }> }) {
  const { connection } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(connection)) return reply(404, "Unknown webhook");
  const raw = await request.text();
  if (raw.length > 100_000) return reply(413, "Payload too large");
  let body: { google_key?: unknown } | null;
  try {
    body = parseJson(raw) as typeof body;
  } catch {
    return reply(400, "Invalid JSON");
  }
  try {
    const admin = adminClient();
    const { data: conn, error } = await admin.from("connections").select("id,workspace_id,status,config,external_account_id")
      .eq("id", connection).eq("provider", "google_ads").maybeSingle();
    if (error) throw new Error(error.message);
    if (!conn || conn.status === "disabled" || conn.status === "demo") return reply(404, "Unknown webhook");
    const expected = googleLeadKey(conn.id, (conn.config as Record<string, string>).leadKeyVersion);
    if (typeof body?.google_key !== "string" || !safeEqual(body.google_key, expected)) return reply(401, "Invalid google_key");
    const lead = parseGoogleLead(body);
    if (!lead) return reply(400, "Missing lead_id");
    await recordLead(admin, conn.workspace_id, lead, { id: conn.id, external_account_id: conn.external_account_id });
    return reply(200);
  } catch (e) {
    console.error(JSON.stringify({ level: "error", webhook: "google-leads", message: e instanceof Error ? e.message : String(e) }));
    return reply(500, "Retry");
  }
}
