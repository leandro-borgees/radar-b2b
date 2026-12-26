import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date, today } from "@/lib/format";
import { UNAVAILABLE } from "@/modules/marketing/brand";
import { loadItems, OBJECTIVES } from "@/modules/marketing/editorial";
import { loadPublications, PUBLISH_CHANNELS, publicationLabel } from "@/modules/marketing/publications";
import { briefAction, cancelItemAction, createItemAction } from "../agencia-actions";

const ROLES = ["owner", "commercial_manager", "media", "sales"] as const;

export default async function EditorialCalendar({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(ROLES);
  const now = today(workspace.timezone);
  const [{ available, items }, queue, events, products] = await Promise.all([
    loadItems(supabase, workspace.id, now),
    loadPublications(supabase, workspace.id),
    supabase.from("calendar_events").select("id,name,starts_on").eq("workspace_id", workspace.id).gte("starts_on", now)
      .order("starts_on").limit(30),
    supabase.from("products").select("id,name").eq("workspace_id", workspace.id).order("name").limit(500),
  ]);
  const dates = (events.data ?? []) as { id: string; name: string; starts_on: string }[];
  const eventName = new Map(dates.map((e) => [e.id, e.name]));
  return (
    <>
      <PageHeader title="Calendário editorial" hint="Temas e objetivos por data. Cada item vira um briefing do estúdio.">
        <Link className={ghostCls} href="/estudio">Voltar</Link>
      </PageHeader>
      <Flash params={await searchParams} />
      {!available ? <p role="alert" className="text-sm">{UNAVAILABLE}</p> : (
        <>
          <Card title="Novo item">
            <form action={createItemAction} className="grid gap-3 sm:grid-cols-2">
              <Field label="Data"><input name="day" type="date" required min={now} className={inputCls} /></Field>
              <Field label="Tema"><input name="theme" required minLength={3} maxLength={160} className={inputCls} /></Field>
              <Field label="Objetivo"><select name="objective" className={inputCls}>{Object.entries(OBJECTIVES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              <Field label="Canal"><input name="channel" required maxLength={60} placeholder="Instagram, e-mail…" className={inputCls} /></Field>
              <Field label="Segmento (opcional)"><input name="segment" maxLength={160} className={inputCls} /></Field>
              <Field label="Produto"><select name="product_id" className={inputCls}><option value="">não informado</option>
                {((products.data ?? []) as { id: string; name: string }[]).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label="Data comemorativa"><select name="calendar_event_id" className={inputCls}><option value="">nenhuma</option>
                {dates.map((e) => <option key={e.id} value={e.id}>{e.name} ({date(e.starts_on)})</option>)}</select></Field>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="mine" defaultChecked /> Sou o responsável</label>
              <div><button className={buttonCls}>Incluir</button></div>
            </form>
          </Card>
          <h2 className="mb-2 mt-6 font-medium">Fila de publicação manual</h2>
          {queue.rows.length ? (
            <ul className="grid gap-1 text-sm">
              {queue.rows.map((p) => (
                <li key={p.id}>
                  <Badge tone={new Date(p.scheduled_at) <= new Date() ? "warn" : "neutral"}>{publicationLabel(p)}</Badge>{" "}
                  <Link className="underline" href={`/estudio/${p.asset_id}`}>
                    {PUBLISH_CHANNELS[p.channel]?.label ?? p.channel} · {new Date(p.scheduled_at).toLocaleString("pt-BR", { timeZone: workspace.timezone })}
                  </Link>
                </li>
              ))}
            </ul>
          ) : <Empty>Nada agendado.</Empty>}

          <h2 className="mb-2 mt-6 font-medium">Próximos itens</h2>
          {items.length ? (
            <Table head={["Data", "Tema", "Objetivo", "Canal", "Ações"]}>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>{date(i.day)}</td>
                  <td>{i.theme}{i.segment ? ` · ${i.segment}` : ""}{i.calendar_event_id && eventName.get(i.calendar_event_id) ? <> <Badge>{eventName.get(i.calendar_event_id)!}</Badge></> : null}</td>
                  <td>{OBJECTIVES[i.objective]}</td>
                  <td>{i.channel}</td>
                  <td className="flex flex-wrap gap-2">
                    {i.brief_id ? <Link className="underline" href={`/estudio/briefing/${i.brief_id}`}>Abrir briefing</Link>
                      : <form action={briefAction}><input type="hidden" name="id" value={i.id} /><button className={ghostCls}>Criar briefing</button></form>}
                    <form action={cancelItemAction}><input type="hidden" name="id" value={i.id} /><button className={ghostCls}>Cancelar</button></form>
                  </td>
                </tr>
              ))}
            </Table>
          ) : <Empty>Nenhum item futuro.</Empty>}
        </>
      )}
    </>
  );
}
