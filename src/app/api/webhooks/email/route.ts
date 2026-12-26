import { adminClient } from "@/lib/supabase/admin";
import { parseEvent, verifyWebhook } from "@/modules/cadence/provider";
import { receiveEvent } from "@/modules/cadence/send";

export async function POST(request: Request) {
  const raw = await request.text();
  if (!verifyWebhook(raw, request.headers, process.env.RESEND_WEBHOOK_SECRET ?? "")) {
    return new Response("Invalid signature", { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  try {
    await receiveEvent(adminClient(), request.headers.get("svix-id")!, parseEvent(payload));
  } catch (e) {
    // Sem 2xx o provedor reentrega; o processamento é repetível.
    console.error(JSON.stringify({ level: "error", webhook: "email", message: e instanceof Error ? e.message : String(e) }));
    return new Response("Retry", { status: 500 });
  }
  return new Response("OK");
}
