import Link from "next/link";
import { Badge, buttonCls, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { renderApproach } from "@/modules/crm/approach";
import { buildQueue, reachable, type Filter, type QueueRow } from "@/modules/crm/queue";
import { commercialMembers } from "@/modules/crm/server";
import { ensureStages } from "@/modules/crm/service";
import { pageNumber, waLink } from "@/modules/crm/util";
import { fetchAll } from "@/modules/reports/fetch";
import { assign, discardContact, registerResult } from "./actions";
import { CopyButton } from "./copy-button";

const SIZE = 25;

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace, user, role } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const filter: Filter = {
    contact: sp.contato === "sem" || sp.contato === "todos" ? sp.contato : "com",
    owner: sp.dono === "minhas" || sp.dono === "sem" ? sp.dono : "todas",
  };
  const open = (await ensureStages(supabase, workspace.id)).filter((s) => s.kind === "open").map((s) => s.id);
  const rows = await fetchAll<QueueRow>((a, b) => supabase.from("opportunities")
    .select("id,company_id,owner_id,next_action_at,companies!inner(name,city,state,domain,contacts(id,email,phone,whatsapp_permission)),events(id,name,starts_on,approach_text)")
    .eq("workspace_id", workspace.id).eq("needs_triage", false).in("stage_id", open).order("id").range(a, b));
  const queue = buildQueue(rows, filter, user.id);
  const page = pageNumber(sp.p), list = queue.slice((page - 1) * SIZE, page * SIZE);
  const members = await commercialMembers(workspace.id);
  const base = `/vendas?contato=${filter.contact}&dono=${filter.owner}`;
  const back = page > 1 ? `${base}&p=${page}` : base;
  return (
    <>
      <PageHeader title="Fila de contato" hint={`${queue.length} empresa(s) para abordar. Retornos vencidos primeiro, depois quem tem contato e feira mais próxima.`} />
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <select className={inputCls + " sm:max-w-48"} name="contato" defaultValue={filter.contact} aria-label="Contato">
          <option value="com">Com contato</option><option value="sem">Sem contato</option><option value="todos">Todas</option>
        </select>
        <select className={inputCls + " sm:max-w-48"} name="dono" defaultValue={filter.owner} aria-label="Responsável">
          <option value="todas">Todos os responsáveis</option><option value="minhas">Minhas</option><option value="sem">Sem responsável</option>
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!list.length ? <Empty>Nada na fila com esse filtro.</Empty> : (
        <>
          <form id="atribuir" action={assign} className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <input type="hidden" name="back" value={back} />
            {role !== "sales" && (
              <select className={inputCls + " sm:max-w-64"} name="owner_id" defaultValue={user.id} aria-label="Atribuir a">
                {members.map((m) => <option key={m.userId} value={m.userId}>{m.email}</option>)}
              </select>
            )}
            <button className={ghostCls}>{role === "sales" ? "Pegar as marcadas" : "Atribuir as marcadas"}</button>
          </form>
          <ul className="space-y-2">{list.map((r) => {
            const c = reachable(r), company = r.companies;
            const text = renderApproach(r.events?.approach_text, { company: company.name, event: r.events?.name, workspace: workspace.name });
            const owner = members.find((m) => m.userId === r.owner_id)?.email;
            return (
              <li key={r.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
                <div className="flex flex-wrap items-baseline gap-2">
                  <input type="checkbox" name="ids" value={r.id} form="atribuir" aria-label={`Marcar ${company.name}`} />
                  <Link className="font-medium underline" href={`/funil/${r.id}`}>{company.name}</Link>
                  {r.next_action_at && <Badge tone="warn">Retorno</Badge>}
                  <span className="text-stone-600">{[r.events?.name, [company.city, company.state].filter(Boolean).join("/"), owner].filter(Boolean).join(" · ")}</span>
                </div>
                {c ? (
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    {c.phone && <a className="underline" href={`tel:+${c.phone}`}>+{c.phone}</a>}
                    {c.phone && <a className="underline" href={waLink(c.phone, text)} target="_blank" rel="noreferrer">WhatsApp</a>}
                    {c.email && <a className="underline" href={`mailto:${c.email}?subject=${encodeURIComponent("Brindes personalizados")}&body=${encodeURIComponent(text)}`}>{c.email}</a>}
                    <form action={discardContact}>
                      <input type="hidden" name="back" value={back} /><input type="hidden" name="contact_id" value={c.id} />
                      <button className="text-stone-500 underline">Contato errado</button>
                    </form>
                  </div>
                ) : <p className="mt-2 text-stone-600">Sem contato. {company.domain && <a className="underline" href={`https://${company.domain}`} target="_blank" rel="noreferrer">Abrir o site</a>}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <CopyButton text={text} />
                  {r.events && <Link className="text-stone-500 underline" href={`/radar/eventos/${r.events.id}#abordagem`}>Editar mensagem da feira</Link>}
                </div>
                <form action={registerResult} className="mt-2 flex flex-wrap gap-2">
                  <input type="hidden" name="back" value={back} /><input type="hidden" name="id" value={r.id} />
                  <button className={buttonCls} name="result" value="interested">Falei: há interesse</button>
                  <button className={ghostCls} name="result" value="no_answer">Não atendeu</button>
                  <button className={ghostCls} name="result" value="refused">Sem interesse</button>
                </form>
              </li>
            );
          })}</ul>
        </>
      )}
      <Pagination page={page} hasNext={queue.length > page * SIZE} base={base} />
    </>
  );
}
