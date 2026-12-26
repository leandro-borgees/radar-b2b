import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { OBSERVATION_LABEL } from "@/modules/intel/competitors";
import { latestSummary, pendingCandidates } from "@/modules/intel/competitor-watch";
import { collectPage, collectWeb, makeSummary, review } from "./actions";

const METHOD = { page_rules: "página, por regras", page_ai: "página, com IA", web_search: "pesquisa na web" };
const POINT = { change: "Mudança", risk: "Risco", recommendation: "Recomendação" };

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { workspace, role } = await requireContext(COMMERCIAL);
  const manager = role === "owner" || role === "commercial_manager";
  const ws = workspace.id, tz = workspace.timezone, db = adminClient();
  const [competitors, pending, summary, observed] = await Promise.all([
    db.from("competitors").select("id,name").eq("workspace_id", ws).eq("active", true).order("name").limit(200),
    pendingCandidates(db, ws), latestSummary(db, ws),
    db.from("competitor_observations").select("id,source_url,observed_at").eq("workspace_id", ws).order("observed_at", { ascending: false }).limit(500),
  ]);
  if (competitors.error || observed.error) throw new Error((competitors.error ?? observed.error)!.message);
  const name = new Map(competitors.data.map((c) => [c.id, c.name]));
  const source = new Map(observed.data.map((o) => [o.id, o]));
  const select = (
    <Field label="Concorrente">
      <select className={inputCls} name="competitor_id" required defaultValue="">
        <option value="" disabled>Escolha</option>
        {competitors.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </Field>
  );

  return (
    <>
      <PageHeader title="Coleta assistida" hint="Só informação pública. Nada vira observação sem a sua aprovação.">
        <Link className={ghostCls} href="/concorrencia">Voltar</Link>
      </PageHeader>
      <Flash params={params} />
      <div className="space-y-4">
        {!competitors.data.length ? <Empty>Cadastre um concorrente ativo em Concorrência.</Empty> : (
          <Card title="Coletar">
            <form action={collectPage} className="flex flex-wrap items-end gap-2">
              {select}
              <Field label="Página do site dele (vazio = página inicial)"><input className={inputCls} type="url" name="url" /></Field>
              <button className={buttonCls}>Ler página</button>
            </form>
            <form action={collectWeb} className="mt-3 flex flex-wrap items-end gap-2">
              {select}
              <button className={ghostCls}>Pesquisar na web (paga, usa a cota)</button>
            </form>
          </Card>
        )}
        <Card title={`Para revisão (${pending.length})`}>
          {!pending.length ? <p className="text-sm text-stone-600">Nada pendente.</p> : (
            <ul className="space-y-3 text-sm">
              {pending.slice(0, 50).map(({ id, value: v }) => (
                <li key={id}>
                  <p><Badge>{OBSERVATION_LABEL[v.kind]}</Badge> {name.get(v.competitorId) ?? "Concorrente"}: {v.title}
                    {" — "}{v.priceCents === null ? "preço não informado" : brl(v.priceCents)}</p>
                  <p className="text-xs text-stone-600">
                    {v.quote ? `Trecho: "${v.quote}"` : "A fonte não trouxe trecho: confira antes."} · {METHOD[v.method]} · {date(v.collectedAt, tz)} ·{" "}
                    <a className="underline" href={v.sourceUrl} target="_blank" rel="noreferrer">fonte</a>
                  </p>
                  <div className="mt-1 flex gap-2">
                    {(["approve", "reject"] as const).map((d) => (
                      <form key={d} action={review}>
                        <input type="hidden" name="id" value={id} /><input type="hidden" name="decision" value={d} />
                        <button className={ghostCls}>{d === "approve" ? "Aprovar" : "Recusar"}</button>
                      </form>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Resumo das observações">
          {summary ? (
            <>
              <p className="text-xs text-stone-600">
                {summary.source === "ai" ? "Gerado por IA e conferido contra as observações" : "Gerado por regras"} em {date(summary.createdAt, tz)}.
                {summary.notice && ` ${summary.notice}`}
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                {summary.points.map((p) => (
                  <li key={p.text}>
                    {POINT[p.kind]}: {p.text}{" "}
                    <span className="text-xs text-stone-600">
                      {p.basis.slice(0, 4).map((b, i) => source.get(b) && (
                        <a key={b} className="mr-2 underline" href={source.get(b)!.source_url} target="_blank" rel="noreferrer">fonte {i + 1}</a>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : <p className="text-sm text-stone-600">Ainda não gerado.</p>}
          {manager && <form action={makeSummary} className="mt-2"><button className={ghostCls}>Atualizar resumo</button></form>}
        </Card>
      </div>
    </>
  );
}
