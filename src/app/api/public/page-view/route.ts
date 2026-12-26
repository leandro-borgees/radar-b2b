import { cookies } from "next/headers";
import { adminClient } from "@/lib/supabase/admin";
import { recordLandingEvent, resolveArm } from "@/modules/site/landing";
import { guard, reply, textFields } from "@/modules/site/public-request";
import { VISITOR_COOKIE } from "@/modules/site/variant";

export async function POST(request: Request) {
  const db = adminClient();
  const blocked = await guard(request, db, "page-view", 60, 4 * 1024);
  if (blocked) return blocked;
  const fields = textFields(await request.formData());
  if (!/^[a-z0-9-]{2,40}$/.test(fields.slug ?? "") || !/^[a-z0-9-]{1,80}$/.test(fields.page ?? "")) return reply({ error: "Dados inválidos." }, 400);
  const { data: ws } = await db.from("workspaces").select("id").eq("slug", fields.slug).maybeSingle();
  if (!ws) return reply({ error: "Site não encontrado." }, 404);
  const arm = await resolveArm(db, ws.id, fields.page, (await cookies()).get(VISITOR_COOKIE)?.value);
  if (arm) await recordLandingEvent(db, ws.id, arm, "view");
  return reply({ ok: true });
}
