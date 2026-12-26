import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Badge, Card, Empty, Field, Flash, PageHeader, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { Trail } from "@/components/trail";
import { requireContext } from "@/lib/auth";
import { uuid } from "@/modules/crm/schemas";
import { flag } from "@/lib/env";
import { date } from "@/lib/format";
import { COMMERCIAL, ROLE_LABEL, type Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { TEMPLATE_COLS, must, type Template } from "@/modules/whatsapp/context";
import { manualBlock } from "@/modules/whatsapp/manual";
import { windowOpen } from "@/modules/whatsapp/eligibility";
import { getConnection } from "@/modules/whatsapp/meta";
import { UNKNOWN, renderTemplate } from "@/modules/whatsapp/send";
import { addEntry, cancelScheduled, markUnsent, retryMessage, sendReply, setPermission, updateConversation } from "../actions";
import { WaDraft } from "../wa-draft";

const STATUS: Record<string, string> = {
  recorded: "Registrada", queued: "Na fila", accepted: "Aceita pela Meta", sent: "Enviada", delivered: "Entregue",
  read: "Lida", failed: "Falhou", blocked: "Bloqueada", received: "Recebida",
};
const DIRECTION: Record<string, string> = { in: "Contato", out: "Equipe", note: "Nota interna", manual_log: "Registro manual" };
const PERMISSION: Record<string, string> = { unknown: "Não informada", transactional: "Somente atendimento", marketing: "Aceita marketing", opted_out: "Pediu para sair" };
const PAGE = 50;

type Params = { ok?: string; erro?: string; resposta?: string; modelo?: string; sugestao?: string; p?: string };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Params> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const ws = workspace.id;
  if (!uuid.safeParse(id).success) notFound();
  const conv = must(await supabase.from("conversations")
    .select("id, phone, status, assignee_id, contact_id, opportunity_id, last_inbound_at, referral")
    .eq("workspace_id", ws).eq("id", id).maybeSingle());
  if (!conv) notFound();
  if (String(conv.phone).startsWith("web:")) redirect(`/atendimento/webchat?id=${conv.id}`);
  if (String(conv.phone).startsWith("mail:")) redirect(conv.opportunity_id ? `/atendimento/${conv.opportunity_id}` : "/atendimento");

  const page = Math.max(1, Number(sp.p) || 1);
  const rows = must(await supabase.from("messages").select("id, direction, body, media, status, status_detail, created_at")
    .eq("workspace_id", ws).eq("conversation_id", id).order("created_at", { ascending: false }).range((page - 1) * PAGE, page * PAGE)) ?? [];
  const older = rows.length > PAGE;
  const messages = rows.slice(0, PAGE).reverse();
  const contact = conv.contact_id
    ? must(await supabase.from("contacts").select("name, whatsapp_permission, permission_source").eq("workspace_id", ws).eq("id", conv.contact_id).maybeSingle())
    : null;
  const opps = conv.contact_id
    ? must(await supabase.from("opportunities").select("id, title").eq("workspace_id", ws)
        .or(`contact_id.eq.${conv.contact_id}${conv.opportunity_id ? `,id.eq.${conv.opportunity_id}` : ""}`).limit(30)) ?? []
    : [];
  const templates = (must(await supabase.from("message_templates").select(TEMPLATE_COLS).eq("workspace_id", ws).order("name")) ?? []) as Template[];
  const quick = templates.filter((t) => t.kind === "quick_reply");
  const provider = templates.filter((t) => t.kind === "provider_template" && t.internal_approved_at && t.provider_status === "APPROVED");
  const chosen = templates.find((t) => t.id === sp.resposta);
  const model = provider.find((t) => t.id === sp.modelo);

  const admin = adminClient();
  const members = must(await admin.from("memberships").select("user_id, role").eq("workspace_id", ws).is("revoked_at", null).in("role", COMMERCIAL)) ?? [];
  const team = await Promise.all(members.map(async (m) => ({
    id: m.user_id as string,
    label: (await admin.auth.admin.getUserById(m.user_id)).data.user?.email ?? ROLE_LABEL[m.role as Role],
  })));
  const connection = await getConnection(admin, ws);
  const connected = connection?.status === "connected";
  const live = connected && flag("ALLOW_LIVE_SEND");
  const open = windowOpen(conv.last_inbound_at);
  const hasPhone = !conv.phone.startsWith("bsuid:");
  const referral = conv.referral as { headline?: string; source_type?: string; source_id?: string; source_url?: string; ctwa_clid?: string } | null;
  const hidden = <input type="hidden" name="conversationId" value={id} />;
  // Resposta sugerida pelo atendimento: só da oportunidade ligada a esta conversa.
  const suggested = sp.sugestao && conv.opportunity_id
    ? must(await supabase.from("lead_qualifications").select("suggested_reply").eq("workspace_id", ws).eq("opportunity_id", conv.opportunity_id).maybeSingle())
    : null;
  const draft = chosen ? renderTemplate(chosen.body, []) : suggested?.suggested_reply ?? "";
  const blocked = hasPhone
    ? await manualBlock(supabase, ws, { phone: conv.phone, permission: contact?.whatsapp_permission ?? null, lastInboundAt: conv.last_inbound_at })
    : null;

  return (
    <>
      <PageHeader title={contact?.name ?? conv.phone} hint={hasPhone ? `+${conv.phone}` : "Usuário sem telefone visível"}>
        <Link className={ghostCls} href="/whatsapp">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <Trail db={supabase} ws={ws} role={role} opportunityId={conv.opportunity_id} here={`/whatsapp/${conv.id}`} />
      <p className="mb-4 flex flex-wrap gap-2 text-sm">
        <Badge tone={live ? "good" : "warn"}>{live ? "Envio real pela Cloud API" : connected ? "Demonstração: envios simulados" : "Desconectado: envios simulados"}</Badge>
        <Badge tone={open ? "good" : "warn"}>{open ? "Janela de 24h aberta" : "Fora da janela: só modelo aprovado"}</Badge>
        {contact && <Badge tone={contact.whatsapp_permission === "opted_out" ? "bad" : "neutral"}>{PERMISSION[contact.whatsapp_permission]}</Badge>}
      </p>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-4">
          <Card title="Histórico">
            {older && <Link className={ghostCls} href={`/whatsapp/${id}?p=${page + 1}`}>Ver anteriores</Link>}
            {page > 1 && <Link className={ghostCls} href={`/whatsapp/${id}`}>Ver recentes</Link>}
            {messages.length === 0 ? <Empty>Sem mensagens.</Empty> : (
              <ul className="space-y-2">
                {messages.map((m) => {
                  const media = m.media as { kind?: string; filename?: string; file?: { filename?: string } } | null;
                  return (
                    <li key={m.id} className={"rounded-md p-3 text-sm " + (m.direction === "in" ? "bg-stone-100" : m.direction === "note" ? "bg-amber-50" : "bg-emerald-50")}>
                      <p className="text-xs text-stone-600">
                        {DIRECTION[m.direction]} · {date(m.created_at, workspace.timezone)}
                        {m.direction === "out" && ` · ${STATUS[m.status]}`}
                      </p>
                      <p className="whitespace-pre-wrap break-words">{m.body}</p>
                      {m.direction === "in" && media?.kind && (
                        <a className="underline" href={`/whatsapp/media/${m.id}`}>Baixar anexo ({media.filename ?? media.kind})</a>
                      )}
                      {media?.file && <p>Anexo: {media.file.filename}</p>}
                      {m.status_detail && <p className="text-xs">{m.status_detail}</p>}
                      {m.direction === "out" && (
                        <form className="mt-1 flex gap-2">
                          {hidden}
                          <input type="hidden" name="messageId" value={m.id} />
                          {["failed", "blocked"].includes(m.status) && m.status_detail !== "Cancelado" && <button className={ghostCls} formAction={retryMessage}>Tentar de novo</button>}
                          {m.status === "queued" && m.status_detail?.startsWith("Agendado") && <button className={ghostCls} formAction={cancelScheduled}>Cancelar agendamento</button>}
                          {m.status === "queued" && m.status_detail === UNKNOWN && <button className={ghostCls} formAction={markUnsent}>Conferi: não saiu</button>}
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <Card title="Responder">
            {quick.length > 0 && (
              <p className="mb-2 flex flex-wrap gap-2">
                {quick.map((t) => <Link key={t.id} className={ghostCls} href={`/whatsapp/${id}?resposta=${t.id}`}>{t.name}</Link>)}
              </p>
            )}
            {provider.length > 0 && (
              <p className="mb-2 flex flex-wrap gap-2 text-sm">Modelos aprovados:
                {provider.map((t) => <Link key={t.id} className="underline" href={`/whatsapp/${id}?modelo=${t.id}`}>{t.name}</Link>)}
              </p>
            )}
            <form action={sendReply} className="space-y-2" key={model?.id ?? chosen?.id ?? (suggested ? "sugestao" : "livre")}>
              {hidden}
              <input type="hidden" name="key" value={randomUUID()} />
              {model ? (
                <>
                  <input type="hidden" name="templateId" value={model.id} />
                  <p className="whitespace-pre-wrap rounded-md border border-stone-200 p-2 text-sm">Prévia: {model.body}</p>
                  <Field label="Parâmetros, um por linha, na ordem {{1}}, {{2}}"><textarea name="params" rows={3} className={inputCls} /></Field>
                </>
              ) : (
                <>
                  <Field label="Mensagem"><textarea name="body" rows={4} className={inputCls} defaultValue={draft} /></Field>
                  <Field label="Anexo (imagem, PDF ou documento)"><input type="file" name="file" className={inputCls} /></Field>
                </>
              )}
              <Field label="Agendar para (opcional)"><input type="datetime-local" name="scheduledFor" className={inputCls} /></Field>
              <button className={buttonCls}>{live ? "Enviar" : "Simular envio"}</button>
            </form>
          </Card>
          {hasPhone && (
            <Card title="Enviar pelo seu WhatsApp (manual)">
              <WaDraft key={chosen?.id ?? "livre"} target={{ conversationId: conv.id }} {...(blocked ? { blocked } : { phone: conv.phone })} initial={draft} />
              <form action={addEntry} className="mt-3 space-y-2">
                {hidden}
                <input type="hidden" name="direction" value="manual_log" />
                <input type="hidden" name="key" value={randomUUID()} />
                <Field label="Registrar o que foi conversado"><textarea name="body" required rows={2} className={inputCls} /></Field>
                <button className={ghostCls}>Registrar contato manual</button>
              </form>
            </Card>
          )}
        </div>
        <div className="space-y-4">
          <Card title="Atendimento">
            <form action={updateConversation} className="space-y-2">
              {hidden}
              <Field label="Responsável">
                <select name="assignee" defaultValue={conv.assignee_id ?? ""} className={inputCls}>
                  <option value="">Ninguém</option>
                  {team.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </Field>
              <Field label="Oportunidade">
                <select name="opportunityId" defaultValue={conv.opportunity_id ?? ""} className={inputCls}>
                  <option value="">Nenhuma</option>
                  {opps.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                </select>
              </Field>
              <Field label="Situação">
                <select name="status" defaultValue={conv.status} className={inputCls}>
                  <option value="open">Aberta</option>
                  <option value="needs_human">Passar para uma pessoa (pausa automações)</option>
                  <option value="closed">Fechada (encerra sequências)</option>
                </select>
              </Field>
              <button className={buttonCls}>Salvar</button>
            </form>
          </Card>
          <Card title="Nota interna">
            <form action={addEntry} className="space-y-2">
              {hidden}
              <input type="hidden" name="direction" value="note" />
              <input type="hidden" name="key" value={randomUUID()} />
              <textarea name="body" required rows={3} aria-label="Nota" className={inputCls} />
              <button className={ghostCls}>Salvar nota</button>
            </form>
          </Card>
          {contact && (
            <Card title="Permissão de contato">
              <p className="mb-2 text-sm text-stone-600">{contact.permission_source ?? "Sem registro de origem."}</p>
              <form action={setPermission} className="space-y-2">
                {hidden}
                <select name="permission" defaultValue={contact.whatsapp_permission} aria-label="Permissão" className={inputCls}>
                  {Object.entries(PERMISSION).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <Field label="Como foi autorizado ou recusado"><input name="source" required className={inputCls} /></Field>
                <button className={ghostCls}>Registrar</button>
              </form>
            </Card>
          )}
          {referral && (
            <Card title="Origem do anúncio">
              <dl className="space-y-1 break-all text-sm">
                {referral.headline && <p>Título: {referral.headline}</p>}
                <p>Tipo: {referral.source_type ?? "—"} · ID: {referral.source_id ?? "—"}</p>
                {referral.source_url?.startsWith("https://") && <a className="underline" href={referral.source_url} target="_blank" rel="noopener noreferrer">Ver origem</a>}
                {referral.ctwa_clid && <p>Clique identificado (ctwa_clid).</p>}
              </dl>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
