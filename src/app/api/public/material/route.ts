import { adminClient } from "@/lib/supabase/admin";
import { deliver, submitCapture } from "@/modules/materials/capture";
import { materialPdf } from "@/modules/materials/assets";
import { renderHtml } from "@/modules/materials/pdf";
import { guard, reply, textFields } from "@/modules/site/public-request";
import { isObviousRobot } from "@/modules/site/robots-ua";

export async function POST(request: Request) {
  const db = adminClient();
  const blocked = await guard(request, db, "material-ip", 10);
  if (blocked) return blocked;
  const fields = textFields(await request.formData());
  // Honeypot: campo invisível que só robôs preenchem.
  if (fields.website) return reply({ error: "Não foi possível enviar." }, 400);
  const result = await submitCapture(db, fields);
  return "error" in result ? reply({ error: result.error }, result.status) : reply(result);
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const db = adminClient();
  const material = await deliver(db, query.get("t") ?? "", new Date(), isObviousRobot(request.headers.get("user-agent")));
  if (!material) return new Response("Link expirado ou material atualizado. Peça um novo na página do material.", {
    status: 410, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
  return query.get("formato") === "html"
    ? new Response(renderHtml(material.content), { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } })
    : new Response(Buffer.from(await materialPdf(db, material.workspaceId, material.content)), {
      headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${material.slug}.pdf"` },
    });
}
