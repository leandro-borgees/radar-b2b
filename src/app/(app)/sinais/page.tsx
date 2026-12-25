import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { PAGE_SIZE, pageNumber } from "@/modules/crm/util";
import { KIND_LABEL, STATUS_LABEL, STATUSES, type Kind, type Status } from "@/modules/signals/signal";
import { accept, dismiss } from "./actions";
import { NewSignal, SmartSearch } from "./ai-panels";

// Vale para as server actions desta tela; a busca na web pode levar minutos.
export const maxDuration = 300;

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
      <div className="mb-4">
        <SmartSearch />
      </div>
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
        <NewSignal />
      </div>
    </>
  );
}
