import { timingSafeEqual } from "node:crypto";
import { sha256 } from "@/lib/crypto";
import { tick } from "@/worker/tick";

export const maxDuration = 300;

/** Chamado pelo agendador da hospedagem com `Authorization: Bearer <CRON_SECRET>`. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const sent = request.headers.get("authorization") ?? "";
  if (!secret || !timingSafeEqual(Buffer.from(sha256(sent)), Buffer.from(sha256(`Bearer ${secret}`)))) {
    return new Response("Não autorizado", { status: 401 });
  }
  // Deixa de pegar jobs aos 240 s; o encerramento é em maxDuration (margem de 5 s).
  await tick(240_000, (maxDuration - 5) * 1000);
  return Response.json({ ok: true });
}
