import { Badge, buttonCls, Card, Field, ghostCls, inputCls } from "@/components/ui";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isWriteService, WRITE_SERVICES, type WriteService } from "@/modules/connectors/google";
import { missingTable } from "@/modules/connectors/service";
import { isStuck, SCOPE_NOTICE, writesOn, type WriteRow } from "@/modules/connectors/write";
import { approve, change, check, notCreated, prepare, revokeWrite } from "./writes-actions";

const STATE = { draft: "Aguardando aprovação", sending: "Enviando", uncertain: "Resultado incerto", done: "Confirmado no Google", failed: "Falhou", cancelled: "Cancelado" };
const ACTION = { create: "criar", update: "alterar", cancel: "cancelar" };

function Fields({ kind, p }: { kind: WriteRow["kind"]; p: Record<string, unknown> }) {
  const v = (k: string) => String(p[k] ?? "");
  const input = (name: string, label: string, value: string, type = "text", required = true) => (
    <Field label={label}><input className={inputCls} name={name} type={type} defaultValue={value} required={required} /></Field>
  );
  const many = (k: string) => (Array.isArray(p[k]) ? (p[k] as string[]).join(", ") : "");
  if (kind === "gmail_draft") {
    return <>
      <input type="hidden" name="thread_id" value={v("threadId")} />
      {input("to", "Para (e-mails separados por vírgula)", many("to"))}
      {input("subject", "Assunto", v("subject"))}
      <Field label="Texto"><textarea className={inputCls} name="body" rows={5} defaultValue={v("body")} required /></Field>
    </>;
  }
  return <>
    {input("summary", "Título do evento", v("summary"))}
    {input("start", "Início (fuso da operação)", v("start"), "datetime-local")}
    {input("end", "Fim", v("end"), "datetime-local")}
    {input("location", "Local", v("location"), "text", false)}
    <Field label="Descrição"><textarea className={inputCls} name="description" rows={2} defaultValue={v("description")} /></Field>
    {input("attendees", "Convidados (e-mails)", many("attendees"), "text", false)}
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="invite" defaultChecked={p.invite === true} />Autorizo convidar esses terceiros (o Google avisa por e-mail)</label>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="allow_conflict" defaultChecked={p.allowConflict === true} />Marcar mesmo com outro compromisso no horário</label>
  </>;
}

/** Escrita opcional (0062): separada das conexões de leitura e desligada por padrão. */
export async function GoogleWrites({ supabase, ws, owner, configured }: { supabase: SupabaseClient; ws: string; owner: boolean; configured: boolean }) {
  const [rows, conns] = await Promise.all([
    supabase.from("google_writes").select("*").eq("workspace_id", ws).order("created_at", { ascending: false }).limit(20),
    supabase.from("connections").select("id,provider,status,display_name,last_error").eq("workspace_id", ws).in("provider", Object.keys(WRITE_SERVICES)),
  ]);
  if (rows.error && !missingTable(rows.error)) throw new Error(rows.error.message);
  if (conns.error) throw new Error(conns.error.message);
  const on = writesOn();
  // Envio parado há minutos é tratado como incerto.
  const list = ((rows.data ?? []) as WriteRow[]).map((r) => (isStuck(r) ? { ...r, state: "uncertain" as const } : r));
  return (
    <div className="mb-6">
      <Card title="Escrita no Google (opcional)">
        {rows.error ? <p className="text-sm">Aplique a migração 0062 para usar rascunhos e eventos.</p> : <div className="space-y-3 text-sm">
          {!on && <p className="rounded-md bg-amber-50 p-2 text-amber-900">Desligada (ALLOW_LIVE_GOOGLE_WRITES). Nada é escrito no Google.</p>}
          <p className="text-xs text-stone-600">{SCOPE_NOTICE}</p>
          {(Object.keys(WRITE_SERVICES) as WriteService[]).map((service) => {
            const conn = conns.data.find((c) => c.provider === service && isWriteService(c.provider) && c.status === "connected");
            return (
              <div key={service} className="space-y-2">
                <p className="font-medium">{WRITE_SERVICES[service].label}: {conn ? `autorizada (${conn.display_name})` : "não autorizada"}</p>
                {owner && configured && on && !conn && <a className={ghostCls} href={`/api/oauth/connectors?servico=${service}`}>Autorizar escrita</a>}
                {owner && conn && <form action={revokeWrite}><input type="hidden" name="connection_id" value={conn.id} /><button className={ghostCls}>Revogar escrita</button></form>}
                {on && conn && <details><summary className="cursor-pointer underline">Preparar {service === "google_gmail_write" ? "rascunho" : "evento"}</summary>
                  <form action={prepare} className="mt-2 max-w-xl space-y-2">
                    <input type="hidden" name="kind" value={service === "google_gmail_write" ? "gmail_draft" : "calendar_event"} />
                    <Fields kind={service === "google_gmail_write" ? "gmail_draft" : "calendar_event"} p={{}} />
                    <button className={buttonCls}>Preparar para aprovação</button>
                  </form></details>}
              </div>
            );
          })}
          <ul className="space-y-3">
            {list.map((r) => (
              <li key={r.id} className="border-t pt-2">
                <p><Badge tone={r.state === "done" ? "good" : r.state === "draft" ? "warn" : r.state === "cancelled" ? "neutral" : "bad"}>{STATE[r.state]}</Badge>{" "}
                  {r.kind === "gmail_draft" ? "Rascunho" : "Evento"}: {String(r.payload.subject ?? r.payload.summary ?? "")} ({ACTION[r.action]})</p>
                {r.error && <p className="text-xs text-red-900">{r.error}</p>}
                <pre className="whitespace-pre-wrap break-words font-sans text-xs text-stone-600">{Object.entries(r.payload).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join("\n")}</pre>
                <div className="flex flex-wrap gap-2">
                  {owner && on && (r.state === "draft" || (r.state === "uncertain" && (r.kind === "calendar_event" || r.action === "update"))) && <form action={approve}>
                    <input type="hidden" name="id" value={r.id} /><input type="hidden" name="hash" value={r.payload_hash} />
                    <button className={buttonCls}>Aprovar e {ACTION[r.action]} no Google</button></form>}
                  {owner && on && r.kind === "gmail_draft" && r.action === "create" && r.state === "uncertain" && <>
                    <form action={check}><input type="hidden" name="id" value={r.id} /><button className={ghostCls}>Conferir no Gmail</button></form>
                    <form action={notCreated}><input type="hidden" name="id" value={r.id} /><button className={ghostCls}>Conferi: não existe no Gmail</button></form>
                  </>}
                  {r.kind === "calendar_event" && r.state !== "cancelled" && r.state !== "sending" && <form action={change}>
                    <input type="hidden" name="id" value={r.id} /><input type="hidden" name="action" value="cancel" /><button className={ghostCls}>Cancelar evento</button></form>}
                </div>
                {r.state !== "cancelled" && r.state !== "sending" && <details><summary className="cursor-pointer text-xs underline">Editar</summary>
                  <form action={change} className="mt-2 max-w-xl space-y-2">
                    <input type="hidden" name="id" value={r.id} /><input type="hidden" name="kind" value={r.kind} />
                    <Fields kind={r.kind} p={r.payload} />
                    <button className={ghostCls}>Salvar alteração</button>
                  </form></details>}
              </li>
            ))}
          </ul>
        </div>}
      </Card>
    </div>
  );
}
