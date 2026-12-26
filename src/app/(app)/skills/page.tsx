import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { agentDef } from "@/modules/agents/registry";
import { AUTONOMY, STATUS } from "@/modules/skills/contract";
import { CATALOG } from "@/modules/skills/catalog";
import { listSkills } from "@/modules/skills/service";
import { install } from "./actions";

type Params = { q?: string; domain?: string; status?: string; ok?: string; erro?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const title = <PageHeader title="Skills comerciais" hint="Procedimentos versionados que os agentes executam. Só geram sugestões: nada é enviado nem alterado." />;
  const probe = await supabase.from("skills").select("id").eq("workspace_id", workspace.id).limit(1);
  if (probe.error?.code === "42P01" || probe.error?.code === "PGRST205") {
    return <>{title}<Card><p className="text-sm">A Central de Skills ainda não está disponível neste ambiente (migração 0029 não aplicada).</p></Card></>;
  }
  if (probe.error) throw new Error(probe.error.message);
  const all = await listSkills(supabase, workspace.id);
  const manage = role === "owner" || role === "commercial_manager";
  const q = (params.q ?? "").toLowerCase();
  const domains = [...new Set(all.map((s) => s.latest.content.domain))].sort();
  const shown = all.filter((s) => {
    const c = s.latest.content, state = s.suspended_at ? "suspended" : s.live?.status ?? s.latest.status;
    return (!q || `${c.name} ${c.purpose} ${s.slug}`.toLowerCase().includes(q))
      && (!params.domain || c.domain === params.domain) && (!params.status || state === params.status);
  });

  return (
    <>
      {title}
      <Flash params={params} />
      <form className="mb-4 grid gap-3 sm:grid-cols-4 sm:items-end">
        <Field label="Buscar"><input className={inputCls} name="q" defaultValue={params.q} /></Field>
        <Field label="Categoria"><select className={inputCls} name="domain" defaultValue={params.domain ?? ""}>
          <option value="">Todas</option>{domains.map((d) => <option key={d}>{d}</option>)}
        </select></Field>
        <Field label="Situação"><select className={inputCls} name="status" defaultValue={params.status ?? ""}>
          <option value="">Todas</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></Field>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {manage && CATALOG.some((c) => !all.some((s) => s.slug === c.slug)) && (
        <form action={install} className="mb-4"><button className={buttonCls}>Instalar Skills iniciais</button></form>
      )}
      {!shown.length ? <Empty>{all.length ? "Nenhuma Skill com esses filtros." : "Nenhuma Skill instalada."}</Empty> : (
        <Table head={["Skill", "Categoria", "Agente", "Autonomia", "Situação", "Vigente"]}>
          {shown.map((s) => {
            const c = s.latest.content, state = s.suspended_at ? "suspended" : s.live?.status ?? s.latest.status;
            return (
              <tr key={s.id}>
                <td><Link className="underline" href={`/skills/${s.id}`}>{c.name}</Link><p className="text-xs text-stone-600">{c.purpose}</p></td>
                <td>{c.domain}</td><td>{agentDef(c.agent)?.label}</td><td>{AUTONOMY[c.autonomy]}</td>
                <td><Badge tone={state === "published" ? "good" : state === "suspended" ? "bad" : "warn"}>{STATUS[state]}</Badge></td>
                <td>{s.live ? `v${s.live.number}` : "nenhuma"}</td>
              </tr>
            );
          })}
        </Table>
      )}
    </>
  );
}
