import { cookies } from "next/headers";
import { adminClient } from "@/lib/supabase/admin";
import { countVisit } from "@/modules/materials/capture";
import { recordLandingEvent, resolveArm } from "@/modules/site/landing";
import { guard, reply, textFields } from "@/modules/site/public-request";
import { isObviousRobot } from "@/modules/site/robots-ua";
import { VISITOR_COOKIE } from "@/modules/site/variant";

export async function POST(request: Request) {
  const db = adminClient();
  const blocked = await guard(request, db, "page-view", 60, 4 * 1024);
  if (blocked) return blocked;
  // Robô óbvio recebe resposta normal; só a visita bruta de material o registra, à parte.
  const robot = isObviousRobot(request.headers.get("user-agent"));
  const fields = textFields(await request.formData());
  if (!/^[a-z0-9-]{2,40}$/.test(fields.slug ?? "") || !/^[a-z0-9-]{1,80}$/.test(fields.material ?? fields.page ?? "")) return reply({ error: "Dados inválidos." }, 400);
  const { data: ws } = await db.from("workspaces").select("id").eq("slug", fields.slug).maybeSingle();
  if (!ws) return reply({ error: "Site não encontrado." }, 404);
  if (fields.material) {
    await countVisit(db, ws.id, fields.material, new Date(), robot);
    return reply({ ok: true });
  }
  if (robot) return reply({ ok: true });
  const arm = await resolveArm(db, ws.id, fields.page, (await cookies()).get(VISITOR_COOKIE)?.value);
  // Só o nome do evento é aceito: nada do que foi digitado no formulário chega aqui.
  if (arm) await recordLandingEvent(db, ws.id, arm, fields.event === "start" ? "start" : "view");
  return reply({ ok: true });
}
