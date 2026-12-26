import { sha256 } from "@/lib/crypto";
import { adminClient } from "@/lib/supabase/admin";
import { proposalFile } from "@/modules/sales/proposal-view";
import { clientIp } from "@/modules/site/hosts";
import { reply } from "@/modules/site/public-request";

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return reply({ error: "Link inválido." }, 404);
  const db = adminClient();
  const { data: allowed, error } = await db.rpc("hit_rate_limit",
    { p_bucket: `proposal-pdf:${sha256(clientIp(request.headers))}`, p_max: 30, p_window_seconds: 600 });
  if (error) throw new Error(error.message);
  if (!allowed) return reply({ error: "Muitas tentativas. Aguarde alguns minutos." }, 429);
  const file = await proposalFile(db, token);
  if (!file) return reply({ error: "Este link expirou ou foi cancelado." }, 404);
  return new Response(Buffer.from(file.bytes), {
    headers: {
      "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${file.name}"`,
      "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "same-origin",
    },
  });
}
