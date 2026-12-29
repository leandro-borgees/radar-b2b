import { timingSafeEqual } from "node:crypto";
import { sha256 } from "@/lib/crypto";
import { adminClient } from "@/lib/supabase/admin";
import { readHealth } from "@/modules/health/service";

export const dynamic = "force-dynamic";

/** Público: só o estado e se o monitor deve avisar. Contagens agregadas exigem o mesmo Bearer do cron. Nunca devolve erro nem segredo. */
export async function GET(request: Request) {
  const headers = { "cache-control": "no-store" };
  try {
    const health = await readHealth(adminClient());
    const secret = process.env.CRON_SECRET;
    const sent = request.headers.get("authorization") ?? "";
    const full = !!secret && timingSafeEqual(Buffer.from(sha256(sent)), Buffer.from(sha256(`Bearer ${secret}`)));
    return Response.json(full ? health : { status: health.status, alert: health.alert }, { status: health.status === "down" ? 503 : 200, headers });
  } catch (e) {
    console.error(JSON.stringify({ level: "error", health: e instanceof Error ? e.message : String(e) }));
    return Response.json({ status: "down" }, { status: 503, headers });
  }
}
