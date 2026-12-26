import Link from "next/link";
import { Badge, Card, Empty, Flash, PageHeader, Pagination, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { flag } from "@/lib/env";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { parsePolicy } from "@/modules/attendance/policy";
import { listInbox, type InboxRow } from "@/modules/attendance/service";
import { PAGE_SIZE, pageNumber } from "@/modules/crm/util";
import { getConnection } from "@/modules/whatsapp/meta";
import { openLead, savePolicy } from "./actions";
import { Simulator } from "./simulator";

const SLA = { pending: ["No prazo", "neutral"], overdue: ["Atrasado", "bad"], met: ["Respondido no prazo", "good"], late: ["Respondido com atraso", "warn"] } as const;
const VIEWS = { aguardando: "Aguardando resposta", humano: "Precisa de pessoa", atrasados: "Atrasados", todos: "Todos" };

function age(since: string, until: number) {
  const min = Math.max(0, Math.floor((until - Date.parse(since)) / 60_000));
  return min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 1440)} d`;
}

type Params = { ok?: string; erro?: string; q?: string; ver?: string; canal?: string; p?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const canConfigure = role === "owner" || role === "commercial_manager";
  const now = new Date();
  const [rows, connection, settings] = await Promise.all([
    listInbox(supabase, workspace.id, workspace.timezone, now),
    getConnection(adminClient(), workspace.id),
    supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle(),
  ]);
  const policy = parsePolicy(settings.data?.channels);
  const live = connection?.status === "connected" && flag("ALLOW_LIVE_SEND");
  const view = sp.ver && sp.ver in VIEWS ? (sp.ver as keyof typeof VIEWS) : "aguardando";
  const active = rows.filter((r) => !r.closed);
  const pick: Record<keyof typeof VIEWS, (r: InboxRow) => boolean> = {
    aguardando: (r) => !r.closed && !r.respondedAt, humano: (r) => !r.closed && r.needsHuman,
    atrasados: (r) => !r.closed && r.sla === "overdue", todos: () => true,
  };
  const term = (sp.q ?? "").trim().toLowerCase();
  const filtered = rows.filter((r) => pick[view](r) && (!term || r.title.toLowerCase().includes(term)) && (!sp.canal || r.channel === sp.canal));
  const page = pageNumber(sp.p);
  const shown = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const answered = rows.filter((r) => r.respondedAt);
  const onTime = answered.filter((r) => r.sla === "met").length;
  const channels = [...new Set(rows.map((r) => r.channel))].sort();

  return (
    <>
      <PageHeader title="Atendimento" hint="Pedidos do site, WhatsApp e anúncios. O prazo da primeira resposta segue o expediente configurado.">
        <Link className={ghostCls} href="/atendimento/webchat">Webchat e proposta automática</Link>
        <Link className={ghostCls} href="/atendimento/conhecimento">Base de conhecimento</Link>
      </PageHeader>
      <Flash params={sp} />
      <p className="mb-4 flex flex-wrap gap-2 text-sm">
        <Badge tone={live ? "good" : "warn"}>{live ? "WhatsApp: envio real ativo" : "WhatsApp sem envio real: envios simulados"}</Badge>
        <Badge tone={policy.autoReply ? "warn" : "neutral"}>Resposta automática: {policy.autoReply ? "ligada" : "desligada"}</Badge>
        <Badge>Aguardando: {active.filter((r) => !r.respondedAt).length}</Badge>
        <Badge tone="bad">Atrasados: {active.filter((r) => r.sla === "overdue").length}</Badge>
        <Badge tone="warn">Precisa de pessoa: {active.filter((r) => r.needsHuman).length}</Badge>
        <Badge>{answered.length ? `Respondidos no prazo: ${onTime} de ${answered.length}` : "Sem respostas registradas ainda"}</Badge>
      </p>
      <form className="mb-4 grid gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]">
        <input name="q" defaultValue={sp.q} aria-label="Buscar por nome" placeholder="Buscar por nome" className={inputCls} />
        <select name="ver" defaultValue={view} aria-label="Situação" className={inputCls}>
          {Object.entries(VIEWS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select name="canal" defaultValue={sp.canal ?? ""} aria-label="Canal" className={inputCls}>
          <option value="">Todos os canais</option>
          {channels.map((c) => <option key={c}>{c}</option>)}
        </select>
        <button className={buttonCls}>Filtrar</button>
      </form>
      {shown.length === 0 ? <Empty>Nenhum atendimento nesta visão.</Empty> : (
        <ul className="space-y-2">
          {shown.map((r) => (
            <li key={`${r.type}:${r.id}`} className="rounded-md border border-stone-200 bg-white p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {r.type === "opportunity"
                  ? <Link className="font-medium underline" href={`/atendimento/${r.id}`}>{r.title}</Link>
                  : <span className="font-medium">{r.title}</span>}
                <span className="flex flex-wrap gap-2">
                  <Badge tone={SLA[r.sla][1]}>{SLA[r.sla][0]}</Badge>
                  {r.needsHuman && <Badge tone="warn">Precisa de pessoa</Badge>}
                  {r.closed && <Badge>Encerrado</Badge>}
                </span>
              </div>
              <p className="text-stone-600">
                {r.channel} · entrada {date(r.since, workspace.timezone)}
                {r.respondedAt ? ` · respondido em ${age(r.since, Date.parse(r.respondedAt))}` : ` · há ${age(r.since, now.getTime())}`}
              </p>
              {r.reason && <p>{r.reason}</p>}
              {r.type === "opportunity" && (
                <p className="text-stone-600">{r.missing === null ? "Ainda não qualificado." : r.missing.length ? `Falta: ${r.missing.join(", ")}` : "Dados completos."}</p>
              )}
              {r.type !== "opportunity" && (
                <form action={openLead} className="mt-2 flex flex-wrap gap-2">
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="type" value={r.type} />
                  <button className={ghostCls}>Abrir oportunidade</button>
                  {r.type === "conversation" && <Link className={ghostCls} href={`/whatsapp/${r.id}`}>Ver conversa</Link>}
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} hasNext={filtered.length > page * PAGE_SIZE}
        base={`/atendimento?${new URLSearchParams({ ver: view, ...(sp.q ? { q: sp.q } : {}), ...(sp.canal ? { canal: sp.canal } : {}) })}`} />
      {canConfigure && (
        <div className="mt-6">
          <Card title="Resposta automática no WhatsApp">
            <p className="mb-2 text-sm text-stone-600">
              Só responde com o agente Atendimento ligado em autonomia de execução, contato com permissão registrada, janela de 24h,
              horário comercial e sem pessoa na conversa. Reclamação, desconto, produção ou dúvida sem resposta vão para uma pessoa.
              Não envia preço, prazo nem cotação.
            </p>
            <form action={savePolicy} className="flex flex-wrap items-center gap-2 text-sm">
              <label className="flex gap-2"><input type="checkbox" name="auto_reply" defaultChecked={policy.autoReply} /> Ligar</label>
              <input name="billed_by" defaultValue={policy.billedBy} maxLength={160} aria-label="Quem fatura os rascunhos automáticos"
                placeholder="Quem fatura (para criar rascunho)" className={`${inputCls} max-w-xs`} />
              <button className={buttonCls}>Salvar</button>
            </form>
          </Card>
        </div>
      )}
      <div className="mt-6">
        <Card title="Simulador de atendimento (teste)"><Simulator /></Card>
      </div>
    </>
  );
}
