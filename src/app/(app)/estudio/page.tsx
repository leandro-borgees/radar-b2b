import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { ROLE_LABEL, type Role } from "@/lib/roles";
import { access } from "@/modules/reports/data";
import { adminClient } from "@/lib/supabase/admin";
import { results } from "@/modules/marketing/publications";
import { adMetricsOf, approvers, FORMATS, loadLibrary, RIGHTS, type LibraryRow } from "@/modules/studio/library";
import { KINDS, kindOf, STATUS } from "@/modules/studio/rules";
import { createBrief } from "./actions";

const ROLES = ["owner", "commercial_manager", "media", "sales"] as const;
const SIZE = 20;
type Params = {
  ok?: string; erro?: string; p?: string; produto?: string; campanha?: string; tipo?: string; status?: string; q?: string;
  formato?: string; direitos?: string; aprovador?: string; de?: string; ate?: string; metricas?: string;
};
type Named = { id: string; name: string };

export default async function Studio({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { supabase, workspace, user, role } = await requireContext(ROLES);
  const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/.test(v) ? v : "");
  const product = uuid(params.produto), campaign = uuid(params.campanha);
  const kind = params.tipo && params.tipo in KINDS ? params.tipo : "";
  const status = params.status && params.status in STATUS ? params.status : "";
  const q = (params.q ?? "").trim().slice(0, 80);
  const page = Math.max(1, Number(params.p) || 1);

  const [products, campaigns, briefs] = await Promise.all([
    supabase.from("products").select("id,name").eq("workspace_id", workspace.id).order("name").limit(500),
    supabase.from("campaigns").select("id,name").eq("workspace_id", workspace.id).order("name").limit(200),
    supabase.from("creative_briefs").select("id,name,product_id,campaign_id").eq("workspace_id", workspace.id)
      .order("created_at", { ascending: false }).limit(500),
  ]);
  const briefList = (briefs.data ?? []) as (Named & { product_id: string | null; campaign_id: string | null })[];
  const matching = briefList.filter((b) => (!product || b.product_id === product) && (!campaign || b.campaign_id === campaign));

  const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  const format = FORMATS.find((v) => v === params.formato) ?? "";
  const rights = params.direitos && params.direitos in RIGHTS ? params.direitos as keyof typeof RIGHTS : "";
  const approver = uuid(params.aprovador), from = day(params.de), to = day(params.ate), measured = params.metricas === "1";
  const can = access(role);
  let rows: LibraryRow[] = [], failed = false;
  try {
    rows = await loadLibrary(supabase, workspace.id, {
      briefIds: product || campaign ? matching.map((b) => b.id) : null, kind, status, q, format, rights, approver, from, to, measured,
    }, { timezone: workspace.timezone, page, size: SIZE });
  } catch (e) {
    console.error(e);
    failed = true;
  }
  const ids = rows.slice(0, SIZE).map((a) => a.id);
  const [approverIds, ads, members, publications] = await Promise.all([
    approvers(supabase, workspace.id).catch(() => [] as string[]),
    adMetricsOf(supabase, workspace.id, ids).catch((e) => { console.error(e); return null; }),
    supabase.from("memberships").select("user_id,role").eq("workspace_id", workspace.id),
    ids.length ? supabase.from("piece_publications").select("id,asset_id,code,tracked_url").eq("workspace_id", workspace.id)
      .eq("status", "published").in("asset_id", ids) : Promise.resolve({ data: [] }),
  ]);
  // Sem a migração 0040 a tabela não existe: segue sem resultado de publicação.
  const published = (publications.data ?? []) as { id: string; asset_id: string; code: string; tracked_url: string | null }[];
  const outcome = can.pipeline && published.length ? await results(adminClient(), workspace.id, published) : null;
  const roleOf = new Map(((members.data ?? []) as { user_id: string; role: Role }[]).map((m) => [m.user_id, ROLE_LABEL[m.role]]));
  const who = (v: string) => (v === user.id ? "Você" : `${roleOf.get(v) ?? "Usuário"} (${v.slice(0, 8)})`);
  const measure = (assetId: string) => {
    if (!ads) return "não foi possível carregar";
    const m = ads.get(assetId);
    const leads = published.filter((p) => p.asset_id === assetId).map((p) => outcome?.get(p.id)).filter((r) => !!r);
    return [
      m ? `${m.impressions} impressões, ${m.clicks} cliques` : "",
      leads.length ? `${leads.reduce((t, r) => t + r.leads, 0)} pedido(s) pelo link` : "",
    ].filter(Boolean).join(" · ") || "sem dados";
  };
  const names = new Map(briefList.map((b) => [b.id, b.name]));
  const base = `/estudio?${new URLSearchParams(Object.entries({
    produto: product, campanha: campaign, tipo: kind, status, q, formato: format, direitos: rights, aprovador: approver, de: from, ate: to,
    metricas: measured ? "1" : "",
  }).filter(([, v]) => v))}`;
  const options = (list: Named[]) => list.map((o) => <option key={o.id} value={o.id}>{o.name}</option>);
  return (
    <>
      <PageHeader title="Estúdio criativo" hint="Briefings, materiais, revisão e exportação. Nada é publicado automaticamente.">
        <Link className={ghostCls} href="/estudio/calendario">Calendário editorial</Link>
        <Link className={ghostCls} href="/estudio/marca">Perfil de marca</Link>
      </PageHeader>
      <Flash params={params} />
      {(failed || briefs.error || products.error) && <p role="alert" className="mb-4 rounded-md bg-red-50 p-3 text-sm text-red-900">Não foi possível carregar os dados.</p>}
      <p className="mb-4 text-sm text-stone-600"><Badge tone="warn">Vídeo: não conectado</Badge> Para vídeo, gere um roteiro/storyboard a partir de um briefing.</p>

      <Card title="Novo briefing">
        <form action={createBrief} className="grid gap-3 sm:grid-cols-2">
          <Field label="Nome"><input name="name" required minLength={3} maxLength={160} className={inputCls} /></Field>
          <Field label="Objetivo"><input name="objective" required maxLength={500} className={inputCls} /></Field>
          <Field label="Público"><input name="audience" required maxLength={300} className={inputCls} /></Field>
          <Field label="Canal"><input name="channel" required maxLength={60} placeholder="Instagram, e-mail…" className={inputCls} /></Field>
          <Field label="Ocasião (opcional)"><input name="occasion" maxLength={120} className={inputCls} /></Field>
          <Field label="Produto"><select name="product_id" className={inputCls}><option value="">não informado</option>{options((products.data ?? []) as Named[])}</select></Field>
          <Field label="Campanha"><select name="campaign_id" className={inputCls}><option value="">sem campanha</option>{options((campaigns.data ?? []) as Named[])}</select></Field>
          <div className="self-end"><button className={buttonCls}>Criar briefing</button></div>
        </form>
      </Card>

      <h2 className="mb-2 mt-6 font-medium">Briefings recentes</h2>
      {briefList.length ? (
        <ul className="flex flex-wrap gap-2">
          {briefList.slice(0, 12).map((b) => <li key={b.id}><Link className={ghostCls} href={`/estudio/briefing/${b.id}`}>{b.name}</Link></li>)}
        </ul>
      ) : <Empty>Nenhum briefing ainda.</Empty>}

      <h2 className="mb-2 mt-6 font-medium">Biblioteca</h2>
      <form className="mb-3 grid gap-2 sm:grid-cols-3">
        <input aria-label="Buscar no texto" name="q" defaultValue={q} placeholder="Buscar no texto" className={inputCls} />
        <select aria-label="Produto" name="produto" defaultValue={product} className={inputCls}><option value="">Todos os produtos</option>{options((products.data ?? []) as Named[])}</select>
        <select aria-label="Campanha" name="campanha" defaultValue={campaign} className={inputCls}><option value="">Todas as campanhas</option>{options((campaigns.data ?? []) as Named[])}</select>
        <select aria-label="Tipo" name="tipo" defaultValue={kind} className={inputCls}><option value="">Todos os tipos</option>{Object.entries(KINDS).filter(([k]) => k !== "video").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="Situação" name="status" defaultValue={status} className={inputCls}><option value="">Todas as situações</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="Formato" name="formato" defaultValue={format} className={inputCls}><option value="">Todos os formatos</option>{FORMATS.map((v) => <option key={v} value={v}>{v}</option>)}</select>
        <select aria-label="Direitos de uso" name="direitos" defaultValue={rights} className={inputCls}><option value="">Direitos: todos</option>{Object.entries(RIGHTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="Aprovador" name="aprovador" defaultValue={approver} className={inputCls}><option value="">Todos os aprovadores</option>{approverIds.map((v) => <option key={v} value={v}>{who(v)}</option>)}</select>
        <label className="flex items-center gap-2 text-sm">Criada de <input type="date" name="de" defaultValue={from} className={inputCls} /></label>
        <label className="flex items-center gap-2 text-sm">até <input type="date" name="ate" defaultValue={to} className={inputCls} /></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="metricas" value="1" defaultChecked={measured} /> Só com métricas</label>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {rows.length ? (
        <Table head={["Peça", "Briefing", "Versão", "Origem", "Situação", "Data", "Aprovador", "Direitos", "Métricas"]}>
          {rows.slice(0, SIZE).map((a) => (
            <tr key={a.id}>
              <td><Link className="underline" href={`/estudio/${a.id}`}>{KINDS[kindOf(a)]}{a.format ? ` ${a.format}` : ""}</Link></td>
              <td>{(a.brief_id && names.get(a.brief_id)) || "não informado"}</td>
              <td>{a.version}</td>
              <td>{a.source === "ai" ? "IA" : a.source === "rules" ? "regras" : "envio"}{a.is_simulation ? " · simulação" : ""}</td>
              <td><Badge tone={a.status === "approved" || a.status === "exported" ? "good" : a.status === "rejected" ? "bad" : "neutral"}>{STATUS[a.status]}</Badge></td>
              <td>{date(a.created_at, workspace.timezone)}</td>
              <td>{a.approved_by ? who(a.approved_by) : "—"}</td>
              <td>{a.license_note ?? "não informado"}</td>
              <td>{measure(a.id)}</td>
            </tr>
          ))}
        </Table>
      ) : <Empty>Nenhum material com esses filtros.</Empty>}
      <Pagination page={page} hasNext={rows.length > SIZE} base={base} />
    </>
  );
}
