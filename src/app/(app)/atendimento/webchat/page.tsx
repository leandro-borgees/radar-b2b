import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, Empty, Flash, PageHeader, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { uuid } from "@/modules/crm/schemas";
import { parseWebchat } from "@/modules/attendance/webchat";
import { parseProposalPolicy } from "@/modules/sales/proposal-send";
import { replyWebchat, rotateTokens, saveChannels, setControl } from "./actions";

type Params = { id?: string; ok?: string; erro?: string };
const WHO: Record<string, string> = { in: "Visitante", out: "Assistente automático", manual_log: "Equipe" };

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const ws = workspace.id;
  const canConfigure = role === "owner" || role === "commercial_manager";
  if (sp.id && !uuid.safeParse(sp.id).success) notFound();
  const [settings, list] = await Promise.all([
    supabase.from("radar_settings").select("channels").eq("workspace_id", ws).maybeSingle(),
    supabase.from("conversations").select("id,status,assignee_id,opportunity_id,last_inbound_at,referral").eq("workspace_id", ws)
      .like("phone", "web:%").gte("last_inbound_at", "1970-01-01").order("last_inbound_at", { ascending: false }).limit(50),
  ]);
  const chat = parseWebchat(settings.data?.channels);
  const proposal = parseProposalPolicy(settings.data?.channels);
  const rows = list.data ?? [];
  const current = sp.id ? (await supabase.from("conversations").select("id,status,assignee_id,opportunity_id,referral")
    .eq("workspace_id", ws).eq("id", sp.id).like("phone", "web:%").maybeSingle()).data : null;
  if (sp.id && !current) notFound();
  const messages = current
    ? (await supabase.from("messages").select("id,direction,body,created_at").eq("workspace_id", ws)
        .eq("conversation_id", current.id).order("created_at").limit(200)).data ?? []
    : [];
  const who = (r: unknown) => (r as { name?: string } | null)?.name ?? "Visitante não identificado";

  return (
    <>
      <PageHeader title="Webchat e proposta automática" hint="Chat das páginas públicas e envio automático de proposta já publicada.">
        <Link className={ghostCls} href="/atendimento">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <p className="mb-4 flex flex-wrap gap-2 text-sm">
        <Badge tone={chat.enabled ? "warn" : "neutral"}>Webchat: {chat.enabled ? "ligado" : "desligado"}</Badge>
        <Badge tone={proposal.autoSend ? "warn" : "neutral"}>Proposta automática: {proposal.autoSend ? "ligada" : "desligada"}</Badge>
      </p>
      {canConfigure && (
        <Card title="Configuração">
          <form action={saveChannels} className="space-y-2 text-sm">
            <label className="flex gap-2"><input type="checkbox" name="webchat" defaultChecked={chat.enabled} /> Mostrar o chat nas páginas públicas</label>
            <label className="flex gap-2"><input type="checkbox" name="ai" defaultChecked={chat.ai} /> Usar IA para entender as mensagens do chat (consome o orçamento de IA)</label>
            <label className="flex gap-2"><input type="checkbox" name="auto_send" defaultChecked={proposal.autoSend} /> Enviar automaticamente, por WhatsApp, a proposta publicada</label>
            <label className="flex gap-2"><input type="checkbox" name="proposal_email" defaultChecked={proposal.email} /> Sem WhatsApp possível, enviar a proposta por e-mail (só a quem já procurou a empresa ou comprou; exige e-mail em modo automático)</label>
            <p className="text-stone-600">O envio de proposta exige o agente de atendimento com autonomia de execução, margem mínima configurada e contato elegível. Sem envio real ativo, fica só simulado.</p>
            <button className={buttonCls}>Salvar</button>
          </form>
          <form action={rotateTokens} className="mt-4 flex flex-wrap items-end gap-2 border-t border-stone-200 pt-3 text-sm">
            <p className="w-full text-stone-600">Trocar os tokens de sessão: use se suspeitar que alguém teve acesso a uma conversa. Quem está no chat precisa começar outra; o histórico fica aqui.</p>
            <label className="grid gap-1">Digite TROCAR<input className={inputCls} name="confirm" autoComplete="off" required /></label>
            <button className={ghostCls}>Trocar tokens do webchat</button>
          </form>
        </Card>
      )}
      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_2fr]">
        <Card title="Conversas do site">
          {!rows.length ? <Empty>Nenhuma conversa.</Empty> : (
            <ul className="space-y-2 text-sm">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link className="underline" href={`/atendimento/webchat?id=${r.id}`} aria-current={r.id === current?.id ? "page" : undefined}>{who(r.referral)}</Link>
                  <span className="block text-stone-600">{date(r.last_inbound_at, workspace.timezone)} · {r.status === "open" ? "assistente" : r.status === "closed" ? "encerrada" : "com a equipe"}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {current && (
          <Card title={who(current.referral)}>
            {current.opportunity_id && <p className="mb-2 text-sm"><Link className="underline" href={`/atendimento/${current.opportunity_id}`}>Resumo, qualificação e cotação no CRM</Link></p>}
            <ul className="space-y-2">
              {messages.map((m) => (
                <li key={m.id} className="rounded-md bg-stone-100 p-2 text-sm">
                  <p className="text-xs text-stone-600">{WHO[m.direction] ?? "Nota"} · {date(m.created_at, workspace.timezone)}</p>
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                </li>
              ))}
            </ul>
            <div className="my-3 flex flex-wrap gap-2">
              {[["take", "Assumir"], ["pause", "Pausar assistente"], ["resume", "Devolver ao assistente"], ["close", "Encerrar"]].map(([action, label]) => (
                <form key={action} action={setControl}>
                  <input type="hidden" name="id" value={current.id} />
                  <button name="action" value={action} className={ghostCls}>{label}</button>
                </form>
              ))}
            </div>
            {current.status !== "closed" && (
              <form action={replyWebchat} className="space-y-2">
                <input type="hidden" name="id" value={current.id} />
                <input type="hidden" name="key" value={randomUUID()} />
                <textarea name="body" required maxLength={2000} rows={3} aria-label="Resposta ao visitante" className={inputCls} />
                <button className={buttonCls}>Responder no chat</button>
              </form>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
