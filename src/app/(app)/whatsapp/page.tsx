import { canonicalStage } from "@/modules/crm/stages";
import Link from "next/link";
import { Badge, Card, Empty, Field, Flash, PageHeader, Pagination, Table, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { must } from "@/modules/whatsapp/context";
import { phoneVariants } from "@/modules/whatsapp/conversations";
import { divergences } from "@/modules/whatsapp/divergences";
import { openConversation } from "./actions";

const STATUS: Record<string, string> = { open: "Aberta", needs_human: "Precisa de pessoa", closed: "Fechada" };
const SIZE = 20;
/** A visão de divergências analisa apenas as conversas mais recentes. */
const SCAN = 200;

type Params = { q?: string; status?: string; minhas?: string; divergentes?: string; p?: string; ok?: string; erro?: string };
type Row = {
  id: string; phone: string; status: string; assignee_id: string | null; contact_id: string | null;
  opportunity_id: string | null; last_inbound_at: string | null;
};

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const ws = workspace.id;
  const page = Math.max(1, Number(params.p) || 1);
  const onlyDivergent = params.divergentes === "1";

  let query = supabase.from("conversations").select("id, phone, status, assignee_id, contact_id, opportunity_id, last_inbound_at").not("phone", "like", "web:%").not("phone", "like", "mail:%")
    .eq("workspace_id", ws).order("last_inbound_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false });
  if (params.status && params.status in STATUS) query = query.eq("status", params.status);
  if (params.minhas === "1") query = query.eq("assignee_id", user.id);
  const q = (params.q ?? "").trim().replace(/[%_,()\\]/g, "");
  if (q) {
    const contacts = must(await supabase.from("contacts").select("id").eq("workspace_id", ws).ilike("name", `%${q}%`).limit(100)) ?? [];
    const digits = q.replace(/\D/g, "");
    const or = [
      ...(contacts.length ? [`contact_id.in.(${contacts.map((c) => c.id).join(",")})`] : []),
      ...(digits.length >= 4 ? [`phone.like.*${digits}*`] : []),
    ];
    query = or.length ? query.or(or.join(",")) : query.eq("phone", "-");
  }
  query = onlyDivergent ? query.limit(SCAN) : query.range((page - 1) * SIZE, page * SIZE);
  const rows = (must(await query) ?? []) as Row[];

  const ids = <T,>(list: (T | null)[]) => [...new Set(list.filter(Boolean))] as T[];
  const contactIds = ids(rows.map((r) => r.contact_id));
  const oppIds = ids(rows.map((r) => r.opportunity_id));
  const contacts = contactIds.length
    ? must(await supabase.from("contacts").select("id, name, phone, whatsapp_permission").eq("workspace_id", ws).in("id", contactIds)) ?? [] : [];
  const opps = oppIds.length
    ? must(await supabase.from("opportunities").select("id, title, owner_id, stage_id").eq("workspace_id", ws).in("id", oppIds)) ?? [] : [];
  const stages = must(await supabase.from("funnel_stages").select("*").eq("workspace_id", ws)) ?? [];
  const sequences = contactIds.length
    ? must(await supabase.from("sequences").select("contact_id").eq("workspace_id", ws).eq("status", "active").in("contact_id", contactIds)) ?? [] : [];

  let items = rows.map((r) => {
    const contact = contacts.find((c) => c.id === r.contact_id);
    const opp = opps.find((o) => o.id === r.opportunity_id);
    const stage = stages.find((s) => s.id === opp?.stage_id);
    return {
      ...r, name: (contact?.name as string | undefined) ?? r.phone, opp: opp?.title as string | undefined, stage: stage?.name as string | undefined,
      issues: divergences({
        conversationStatus: r.status, lastInboundAt: r.last_inbound_at, hasContact: !!contact,
        phoneMatches: !!contact?.phone && phoneVariants(r.phone).includes(contact.phone),
        optedOut: contact?.whatsapp_permission === "opted_out",
        activeSequences: sequences.filter((s) => s.contact_id === r.contact_id).length, assigneeId: r.assignee_id,
        opportunity: opp && stage ? { stageName: canonicalStage(stage), stageKind: stage.kind, ownerId: opp.owner_id } : null,
      }),
    };
  });
  if (onlyDivergent) items = items.filter((i) => i.issues.length).slice((page - 1) * SIZE, page * SIZE + 1);
  const hasNext = items.length > SIZE;
  items = items.slice(0, SIZE);

  const base = "/whatsapp?" + new URLSearchParams(
    Object.entries({ q: params.q, status: params.status, minhas: params.minhas, divergentes: params.divergentes })
      .filter((e): e is [string, string] => !!e[1]),
  ).toString();

  return (
    <>
      <PageHeader title="WhatsApp" hint="Caixa de entrada da operação">
        <div className="flex flex-wrap gap-2">
          <Link className={ghostCls} href="/whatsapp/modelos">Modelos e respostas</Link>
          <Link className={ghostCls} href="/whatsapp/automacoes">Automações</Link>
          <Link className={ghostCls} href="/whatsapp/conexao">Conexão</Link>
        </div>
      </PageHeader>
      <Flash params={params} />
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <Field label="Buscar nome ou telefone"><input name="q" defaultValue={params.q} className={inputCls} /></Field>
        <Field label="Situação">
          <select name="status" defaultValue={params.status ?? ""} className={inputCls}>
            <option value="">Todas</option>
            {Object.entries(STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <label className="flex items-center gap-1 text-sm"><input type="checkbox" name="minhas" value="1" defaultChecked={params.minhas === "1"} /> Minhas</label>
        <label className="flex items-center gap-1 text-sm"><input type="checkbox" name="divergentes" value="1" defaultChecked={onlyDivergent} /> Com divergência</label>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {items.length === 0 ? <Empty>Nenhuma conversa encontrada.</Empty> : (
        <Table head={["Contato", "Situação", "Oportunidade", "Última mensagem recebida", "Divergências"]}>
          {items.map((i) => (
            <tr key={i.id}>
              <td><Link className="font-medium underline" href={`/whatsapp/${i.id}`}>{i.name}</Link></td>
              <td><Badge tone={i.status === "needs_human" ? "warn" : "neutral"}>{STATUS[i.status]}</Badge></td>
              <td>{i.opp ? `${i.opp} (${i.stage})` : "—"}</td>
              <td>{date(i.last_inbound_at, workspace.timezone)}</td>
              <td>{i.issues.map((x) => <p key={x}><Badge tone="warn">{x}</Badge></p>)}</td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={hasNext} base={base} />
      <details className="mt-6 max-w-md">
        <summary className="cursor-pointer text-sm font-semibold text-ink">+ Iniciar conversa</summary>
        <div className="mt-3"><Card>
          <form action={openConversation} className="space-y-2">
            <Field label="Telefone com DDD"><input name="phone" required inputMode="tel" className={inputCls} /></Field>
            <Field label="Nome (se for contato novo)"><input name="name" className={inputCls} /></Field>
            <button className={buttonCls}>Abrir</button>
          </form>
        </Card></div>
      </details>
    </>
  );
}
