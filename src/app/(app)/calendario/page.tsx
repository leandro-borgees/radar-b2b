import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { BASE_YEAR, CATEGORIES, CATEGORY_LABEL, MONTHS, prospectFrom, type Category } from "@/modules/intel/calendar";
import Link from "next/link";
import { computeDates, copyToNextYear, importCalendar, removeEvent, saveEvent } from "./actions";
import { planEvent } from "./campanhas/actions";

type Row = {
  id: string; name: string; year: number; month: number; starts_on: string | null; ends_on: string | null; category: Category;
  segment: string | null; city: string | null; source_name: string; source_url: string | null; verified_at: string | null;
  date_status: "estimated" | "confirmed"; lead_days: number; active: boolean;
};
type Params = { ano?: string; categoria?: string; q?: string; ok?: string; erro?: string };

function EventForm({ e, year }: { e?: Row; year: number }) {
  return (
    <form action={saveEvent} className="mt-3 grid gap-3 sm:grid-cols-3">
      {e && <input type="hidden" name="id" value={e.id} />}
      <Field label="Nome"><input className={inputCls} name="name" required minLength={2} maxLength={160} defaultValue={e?.name} /></Field>
      <Field label="Ano"><input className={inputCls} type="number" name="year" min={2024} max={2100} required defaultValue={e?.year ?? year} /></Field>
      <Field label="Mês">
        <select className={inputCls} name="month" defaultValue={e?.month ?? 1}>
          {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
        </select>
      </Field>
      <Field label="Início (se conhecido)"><input className={inputCls} type="date" name="starts_on" defaultValue={e?.starts_on ?? ""} /></Field>
      <Field label="Fim"><input className={inputCls} type="date" name="ends_on" defaultValue={e?.ends_on ?? ""} /></Field>
      <Field label="Categoria">
        <select className={inputCls} name="category" defaultValue={e?.category ?? "seasonal"}>
          {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
        </select>
      </Field>
      <Field label="Segmento"><input className={inputCls} name="segment" maxLength={80} defaultValue={e?.segment ?? ""} /></Field>
      <Field label="Cidade"><input className={inputCls} name="city" maxLength={80} defaultValue={e?.city ?? ""} /></Field>
      <Field label="Antecedência (dias)"><input className={inputCls} type="number" name="lead_days" min={0} max={365} required defaultValue={e?.lead_days ?? 75} /></Field>
      <Field label="Fonte"><input className={inputCls} name="source_name" required maxLength={120} defaultValue={e?.source_name} /></Field>
      <Field label="Link da fonte"><input className={inputCls} type="url" name="source_url" defaultValue={e?.source_url ?? ""} /></Field>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-1"><input type="checkbox" name="confirmed" defaultChecked={e?.date_status === "confirmed"} />Data conferida na fonte</label>
        {e && <label className="flex items-center gap-1"><input type="checkbox" name="active" defaultChecked={e.active} />Ativo</label>}
      </div>
      <button className={buttonCls + " justify-self-start"}>Salvar</button>
    </form>
  );
}

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext([...COMMERCIAL, "media"]);
  const manager = role === "owner" || role === "commercial_manager";
  const day = today(workspace.timezone);
  const requested = Number(params.ano);
  const year = Number.isInteger(requested) && requested >= 2024 && requested <= 2100 ? requested : BASE_YEAR;
  const category = CATEGORIES.find((c) => c === params.categoria);
  const q = (params.q ?? "").trim().slice(0, 80);

  let query = supabase.from("calendar_events")
    .select("id,name,year,month,starts_on,ends_on,category,segment,city,source_name,source_url,verified_at,date_status,lead_days,active")
    .eq("workspace_id", workspace.id).eq("year", year);
  if (category) query = query.eq("category", category);
  if (q) query = query.ilike("name", `%${q.replace(/[\\%_]/g, "\\$&")}%`);
  // Um ano de calendário cabe em uma página, agrupado por mês.
  const { data, error } = await query.order("month").order("starts_on", { nullsFirst: false }).order("name").limit(500);
  if (error) throw new Error(error.message);
  const rows = data as Row[];

  const categories = manager
    ? (await supabase.from("categories").select("id,name").eq("workspace_id", workspace.id).order("name")).data ?? [] : [];

  return (
    <>
      <PageHeader title="Calendário" hint="Datas e feiras, com quando começar a prospectar" />
      <Flash params={params} />
      <p className="mb-4 text-sm"><Link className="underline" href="/calendario/campanhas">Campanhas sazonais (planos e antecedência)</Link></p>
      <form className="mb-4 grid gap-2 sm:grid-cols-4">
        <input className={inputCls} type="number" name="ano" min={2024} max={2100} defaultValue={year} aria-label="Ano" />
        <select className={inputCls} name="categoria" defaultValue={category ?? ""} aria-label="Categoria">
          <option value="">Todas as categorias</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
        </select>
        <input className={inputCls} name="q" defaultValue={q} aria-label="Buscar pelo nome" placeholder="Nome" />
        <button className={ghostCls}>Filtrar</button>
      </form>
      {manager && (
        <div className="mb-4 flex flex-wrap gap-2">
          {year === BASE_YEAR && <form action={importCalendar}><button className={buttonCls}>Importar calendário-base {BASE_YEAR}</button></form>}
          {rows.length > 0 && <form action={computeDates}><input type="hidden" name="year" value={year} /><button className={ghostCls}>Calcular datas móveis e fixas</button></form>}
          {rows.length > 0 && year < 2100 && (
            <form action={copyToNextYear}><input type="hidden" name="year" value={year} /><button className={ghostCls}>Copiar {year} para {year + 1} (como estimativa)</button></form>
          )}
        </div>
      )}
      {!rows.length ? <Empty>Nenhuma data para {year} com esses filtros.</Empty> : MONTHS.map((month, i) => {
        const list = rows.filter((r) => r.month === i + 1);
        if (!list.length) return null;
        return (
          <section key={month} className="mb-4">
            <h2 className="mb-2 font-medium capitalize">{month} de {year}</h2>
            <ul className="space-y-2">
              {list.map((e) => {
                const p = prospectFrom(e);
                const over = (e.ends_on ?? e.starts_on ?? `${e.year}-${String(e.month).padStart(2, "0")}-31`) < day;
                return (
                  <li key={e.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium">{e.name}</p>
                      <Badge>{CATEGORY_LABEL[e.category]}</Badge>
                      <Badge tone={e.date_status === "confirmed" ? "good" : "warn"}>{e.date_status === "confirmed" ? "Data confirmada" : "Data estimada"}</Badge>
                      {!e.active && <Badge tone="warn">Inativo</Badge>}
                      {!over && e.active && p.date <= day && <Badge tone="good">Prospectar agora</Badge>}
                    </div>
                    <p>
                      {e.starts_on ? `${date(e.starts_on)}${e.ends_on && e.ends_on !== e.starts_on ? ` a ${date(e.ends_on)}` : ""}` : "Dia não informado"}
                      {" · "}{e.city || "cidade não informada"}{e.segment && ` · ${e.segment}`}
                    </p>
                    <p>Começar a prospectar em {p.approximate ? `torno de ${MONTHS[Number(p.date.slice(5, 7)) - 1]} de ${p.date.slice(0, 4)} (aproximado)` : date(p.date)} · {e.lead_days} dias antes</p>
                    <p className="text-stone-600">
                      Fonte: {e.source_url ? <a className="underline" href={e.source_url} target="_blank" rel="noreferrer">{e.source_name}</a> : e.source_name}
                    </p>
                    {manager && !over && e.active && e.starts_on && (
                      <form action={planEvent} className="mt-1">
                        <input type="hidden" name="event" value={e.id} />
                        <select className={inputCls + " mr-2 w-auto"} name="category" aria-label={`Categoria das ofertas de ${e.name}`}>
                          <option value="">Todo o catálogo</option>
                          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        <input className={inputCls + " mr-2 w-40"} name="budget" type="number" min={0} step="0.01" placeholder="Orçamento (R$)" aria-label={`Orçamento sugerido de ${e.name}`} />
                        <button className={ghostCls}>Planejar campanha</button>
                      </form>
                    )}
                    {manager && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-stone-600">Editar</summary>
                        <EventForm e={e} year={year} />
                        <form action={removeEvent} className="mt-2">
                          <input type="hidden" name="id" value={e.id} /><input type="hidden" name="year" value={year} />
                          <button className={ghostCls}>Excluir</button>
                        </form>
                      </details>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {manager && <Card title="Nova data"><EventForm year={year} /></Card>}
    </>
  );
}
