import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { PAGE_SIZE, pageNumber } from "@/modules/crm/util";
import { KIND_LABEL, KINDS, STATUS_LABEL, STATUSES, type Kind, type Status } from "@/modules/signals/signal";
import { accept, addSignal, dismiss } from "./actions";

type Row = {
  id: string; kind: Kind; company_name: string; description: string; occurs_on: string | null; city: string | null;
  source_name: string; source_url: string | null; evidence: string | null; score: number | null; opportunity_id: string | null;
};
type Params = { status?: string; p?: string; revisar?: string; empresa?: string; ok?: string; erro?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const status: Status = STATUSES.find((s) => s === params.status) ?? "new";
  const page = pageNumber(params.p);
  const { data, error } = await supabase.from("signals")
    .select("id,kind,company_name,description,occurs_on,city,source_name,source_url,evidence,score,opportunity_id")
    .eq("workspace_id", workspace.id).eq("status", status).order("created_at", { ascending: false }).order("id")
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (error) throw new Error(error.message);
  const rows = data as Row[];
  const similar = params.revisar && params.empresa
    ? (await supabase.from("companies").select("id,name").eq("workspace_id", workspace.id).eq("id", params.empresa).maybeSingle()).data
    : null;

  return (
    <>
      <PageHeader title="Sinais" hint="Indícios de que uma empresa pode precisar de brindes" />
      <Flash params={params} />
      {similar && (
        <div className="mb-4">
          <Card title={`Já existe a empresa "${similar.name}"`}>
            <div className="flex flex-wrap gap-2">
              <form action={accept}>
                <input type="hidden" name="id" value={params.revisar} />
                <input type="hidden" name="company_id" value={similar.id} />
                <button className={buttonCls}>É a mesma: usar o cadastro</button>
              </form>
              <form action={accept}>
                <input type="hidden" name="id" value={params.revisar} />
                <input type="hidden" name="new_company" value="1" />
                <button className={ghostCls}>É outra: criar empresa</button>
              </form>
            </div>
          </Card>
        </div>
      )}
      <nav aria-label="Situação dos sinais" className="mb-4 flex flex-wrap gap-2">
        {STATUSES.map((s) => (
          <Link key={s} href={`/sinais?status=${s}`} aria-current={s === status ? "page" : undefined}
            className={s === status ? buttonCls : ghostCls}>{STATUS_LABEL[s]}</Link>
        ))}
      </nav>
      {!rows.length ? <Empty>Nenhum sinal aqui.</Empty> : (
        <ul className="space-y-2">
          {rows.slice(0, PAGE_SIZE).map((s) => (
            <li key={s.id} className="rounded-lg border border-stone-200 bg-white p-3">
              <p className="font-medium">{s.company_name}</p>
              <p className="text-sm">{s.description}</p>
              <p className="text-sm text-stone-600">
                {s.occurs_on ? date(s.occurs_on) : "sem data"} · {s.city || "cidade não informada"} ·{" "}
                {s.source_url ? <a className="underline" href={s.source_url} target="_blank" rel="noreferrer">{s.source_name}</a> : s.source_name}
              </p>
              {s.evidence && <p className="mt-1 text-sm text-stone-600">Evidência: {s.evidence}</p>}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Badge>{KIND_LABEL[s.kind]}</Badge>
                {s.score !== null && <Badge>Nota {s.score}</Badge>}
                {status === "new" && (
                  <>
                    <form action={accept}><input type="hidden" name="id" value={s.id} /><button className={buttonCls}>Aceitar</button></form>
                    <form action={dismiss}><input type="hidden" name="id" value={s.id} /><button className={ghostCls}>Descartar</button></form>
                  </>
                )}
                {s.opportunity_id && <Link className="text-sm underline" href={`/funil/${s.opportunity_id}`}>Ver oportunidade</Link>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} hasNext={rows.length > PAGE_SIZE} base={`/sinais?status=${status}`} />
      <div className="mt-6">
        <Card title="Novo sinal">
          <form action={addSignal} className="grid gap-3 sm:grid-cols-2">
            <Field label="Tipo">
              <select className={inputCls} name="kind" required defaultValue="">
                <option value="" disabled>Escolha</option>
                {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            </Field>
            <Field label="Empresa"><input className={inputCls} name="companyName" required minLength={2} maxLength={200} /></Field>
            <div className="sm:col-span-2">
              <Field label="Descrição"><textarea className={inputCls} name="description" required minLength={3} maxLength={1000} rows={2} /></Field>
            </div>
            <Field label="Data do fato"><input className={inputCls} type="date" name="occursOn" /></Field>
            <Field label="Cidade"><input className={inputCls} name="city" maxLength={80} /></Field>
            <Field label="Fonte"><input className={inputCls} name="sourceName" maxLength={120} placeholder="Cadastro manual" /></Field>
            <Field label="Link da fonte"><input className={inputCls} type="url" name="sourceUrl" /></Field>
            <div className="sm:col-span-2">
              <Field label="Evidência"><textarea className={inputCls} name="evidence" maxLength={2000} rows={2} /></Field>
            </div>
            <Field label="Nota de 0 a 100 (opcional)"><input className={inputCls} type="number" name="score" min={0} max={100} /></Field>
            <button className={buttonCls + " self-end"}>Registrar sinal</button>
          </form>
        </Card>
      </div>
    </>
  );
}
