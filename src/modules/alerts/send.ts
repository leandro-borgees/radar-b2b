/**
 * E-mail transacional aos destinatários que a operação configurou (nunca a clientes).
 * Um e-mail agrupado por destinatário; cada categoria tem dedupe (mesmos itens, 24 h) e intervalo mínimo,
 * reservados antes do envio. Envio real exige ALLOW_LIVE_SEND (liveProvider); sem ele nada é reservado.
 * Exceção explícita à pausa de emergência: estes avisos ao próprio dono continuam saindo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { release, reserve } from "@/lib/reserve";
import { must } from "@/modules/cadence/context";
import type { EmailProvider } from "@/modules/cadence/provider";
import { liveProvider } from "@/modules/cadence/send";
import { parseSettings } from "@/modules/cadence/settings";
import { isoToZoned } from "@/modules/crm/util";
import { collect, type Finding } from "./collect";
import { CATEGORIES, isQuiet, parseAlerts, type AlertSettings, type Category } from "./settings";

const DAY = 86_400_000;

export async function sendAlerts(db: SupabaseClient, o: { provider?: EmailProvider | null; now?: Date } = {}) {
  const provider = o.provider === undefined ? liveProvider() : o.provider;
  if (!provider) return 0;
  const now = o.now ?? new Date();
  const all = must(await db.from("radar_settings").select("workspace_id,channels").limit(1000)) as { workspace_id: string; channels: unknown }[];
  let sent = 0;
  for (const row of all) {
    const s = parseAlerts(row.channels);
    if (!s.enabled || !s.recipients.length || !s.categories.length) continue;
    // Uma operação com problema não impede o aviso das outras.
    try {
      sent += await alertWorkspace(db, row.workspace_id, s, parseSettings(row.channels).email, provider, now);
    } catch (e) {
      console.error(JSON.stringify({ level: "error", alerts: row.workspace_id, message: e instanceof Error ? e.message : String(e) }));
    }
  }
  return sent;
}

async function alertWorkspace(db: SupabaseClient, ws: string, s: AlertSettings, from: { fromEmail: string; fromName: string },
  provider: EmailProvider, now: Date) {
  if (!from.fromEmail) return 0;
  const workspace = must(await db.from("workspaces").select("name,timezone").eq("id", ws).single()) as { name: string; timezone: string };
  if (isQuiet(s, Number(isoToZoned(now.toISOString(), workspace.timezone).slice(11, 13)))) return 0;
  const findings = (await collect(db, ws, workspace.timezone, now)).filter((f) => s.categories.includes(f.category));
  if (!findings.length) return 0;
  const byCategory = Map.groupBy(findings, (f) => f.category);

  let sent = 0;
  for (const to of new Set(s.recipients.map((r) => r.toLowerCase()))) {
    const base = `${ws}:${sha256(to).slice(0, 16)}`;
    const due: [Category, Finding[]][] = [];
    const held: [string, string][] = [];
    for (const [category, list] of byCategory) {
      const same = `${base}:${category}:${sha256(list.flatMap((f) => f.ids).sort().join(",")).slice(0, 16)}`;
      if (!await reserve(db, "alert_dedupe", same, { ws, now, windowMs: DAY })) continue;
      const cool = `${base}:${category}`;
      if (!await reserve(db, "alert_cooldown", cool, { ws, now, windowMs: s.cooldownMinutes * 60_000 })) {
        await release(db, "alert_dedupe", same);
        continue;
      }
      held.push(["alert_dedupe", same], ["alert_cooldown", cool]);
      due.push([category, list]);
    }
    if (!due.length) continue;

    const link = (path: string) => `${appUrl()}${path}`;
    const r = await provider.send({
      from: from.fromName ? `${from.fromName.replace(/[<>"\r\n]/g, "")} <${from.fromEmail}>` : from.fromEmail,
      to,
      subject: `Radar (${workspace.name}): ${due.map(([c]) => CATEGORIES[c].label).join(", ")}`.slice(0, 180),
      text: due.flatMap(([c, list]) => [CATEGORIES[c].label.toUpperCase(), ...list.map((f) => `- ${f.title}\n  ${link(f.path)}`), ""]).join("\n")
        + `\nPara mudar ou desligar estes avisos: ${link("/configuracoes/email")}`,
      idempotencyKey: `alert-${sha256(`${held.map((h) => h[1]).join("|")}|${now.toISOString().slice(0, 16)}`)}`,
    });
    if (!r.ok) {
      // Só "aguarde" garante que nada saiu e vale tentar logo; recusa e dúvida esperam o intervalo.
      if (r.kind === "rate_limited") for (const [scope, key] of held) await release(db, scope, key);
      console.error(JSON.stringify({ level: "error", alerts: ws, message: r.error }));
      continue;
    }
    sent++;
    must(await db.from("audit_log").insert({ workspace_id: ws, actor_id: null, action: "alert_email_sent", entity: "workspaces",
      entity_id: ws, detail: { categorias: due.map(([c]) => c), provider_id: r.id } }));
  }
  return sent;
}
