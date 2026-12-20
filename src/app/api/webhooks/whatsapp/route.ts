import { adminClient } from "@/lib/supabase/admin";
import { ingest } from "@/modules/whatsapp/inbound";
import { parseWebhook, safeEqual, verifySignature } from "@/modules/whatsapp/webhook";

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const expected = process.env.WHATSAPP_VERIFY_TOKEN;
  if (!expected || q.get("hub.mode") !== "subscribe" || !safeEqual(q.get("hub.verify_token") ?? "", expected)) {
    return new Response("Forbidden", { status: 403 });
  }
  return new Response(q.get("hub.challenge") ?? "", { headers: { "content-type": "text/plain" } });
}

export async function POST(request: Request) {
  const raw = Buffer.from(await request.arrayBuffer());
  if (!verifySignature(raw, request.headers.get("x-hub-signature-256"), process.env.WHATSAPP_APP_SECRET ?? "")) {
    return new Response("Invalid signature", { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  try {
    await ingest(adminClient(), parseWebhook(payload));
  } catch (e) {
    // Sem 200 a Meta reentrega; o processamento é repetível.
    console.error(JSON.stringify({ level: "error", webhook: "whatsapp", message: e instanceof Error ? e.message : String(e) }));
    return new Response("Retry", { status: 500 });
  }
  return new Response("OK");
}
