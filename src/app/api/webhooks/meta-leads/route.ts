import { adminClient } from "@/lib/supabase/admin";
import { ingestMetaLeads } from "@/modules/ads/lead-intake";
import { parseJson, parseMetaWebhook } from "@/modules/ads/leads";
import { safeEqual, verifySignature } from "@/modules/whatsapp/webhook";

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const expected = process.env.META_LEADS_VERIFY_TOKEN;
  if (!expected || q.get("hub.mode") !== "subscribe" || !safeEqual(q.get("hub.verify_token") ?? "", expected)) {
    return new Response("Forbidden", { status: 403 });
  }
  return new Response(q.get("hub.challenge") ?? "", { headers: { "content-type": "text/plain" } });
}

export async function POST(request: Request) {
  const raw = Buffer.from(await request.arrayBuffer());
  if (!verifySignature(raw, request.headers.get("x-hub-signature-256"), process.env.META_APP_SECRET ?? "")) {
    return new Response("Invalid signature", { status: 401 });
  }
  let payload: unknown;
  try {
    payload = parseJson(raw.toString("utf8"));
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  try {
    // Sem 200 a Meta reentrega; o processamento é repetível.
    if (!await ingestMetaLeads(adminClient(), parseMetaWebhook(payload))) return new Response("Retry", { status: 500 });
  } catch (e) {
    console.error(JSON.stringify({ level: "error", webhook: "meta-leads", message: e instanceof Error ? e.message : String(e) }));
    return new Response("Retry", { status: 500 });
  }
  return new Response("OK");
}
