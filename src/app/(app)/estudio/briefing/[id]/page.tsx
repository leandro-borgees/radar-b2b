import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { imageConfig } from "@/modules/studio/image";
import { FORMATS, KINDS, kindOf, STATUS, TEXT_KINDS } from "@/modules/studio/rules";
import { ASSET_COLS, loadBrief, loadFacts, type AssetRow } from "@/modules/studio/service";
import { askImage, createPiece, runImage } from "../../actions";

const ROLES = ["owner", "commercial_manager", "media", "sales"] as const;
type Approval = { id: string; status: string; content: { briefId?: string; format?: string; prompt?: string }; expires_at: string };

export default async function BriefPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { id } = await params;
  const { supabase, workspace, role } = await requireContext(ROLES);
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const brief = await loadBrief(supabase, workspace.id, id);
  if (!brief) notFound();
  const facts = await loadFacts(supabase, workspace.id, brief.product_id);
  const assets = await supabase.from("creative_assets").select(ASSET_COLS).eq("workspace_id", workspace.id).eq("brief_id", id)
    .order("created_at", { ascending: false }).limit(50);
  const canImage = role !== "sales";
  const cfg = imageConfig(process.env);
  let approvals: Approval[] = [], failures: { id: string; last_error: string | null }[] = [];
  if (canImage) {
    const db = adminClient();
    const [a, j] = await Promise.all([
      db.from("approvals").select("id,status,content,expires_at").eq("workspace_id", workspace.id).eq("action_kind", "media.generate")
        .order("created_at", { ascending: false }).limit(100),
      db.from("jobs").select("id,last_error,payload").eq("workspace_id", workspace.id).eq("kind", "studio.image").eq("status", "failed")
        .order("created_at", { ascending: false }).limit(50),
    ]);
    approvals = ((a.data ?? []) as Approval[]).filter((x) => x.content.briefId === id).slice(0, 10);
    failures = ((j.data ?? []) as { id: string; last_error: string | null; payload: { briefId?: string } }[])
      .filter((x) => x.payload.briefId === id).slice(0, 5);
  }
  const rows = (assets.data ?? []) as AssetRow[];

  return (
    <>
      <PageHeader title={brief.name} hint={`${brief.channel} · ${brief.audience}`}><Link className={ghostCls} href="/estudio">Voltar</Link></PageHeader>
      <Flash params={await searchParams} />
      <Card title="Briefing">
        <p className="text-sm">Objetivo: {brief.objective}</p>
        <p className="text-sm">Ocasião: {brief.occasion ?? "não informado"}</p>
        <p className="text-sm">Produto: {facts?.name ?? "não informado"}</p>
      </Card>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Card title="Criar material">
          <form action={createPiece} className="grid gap-3">
            <input type="hidden" name="brief_id" value={id} />
            <Field label="Tipo"><select name="kind" className={inputCls}>{TEXT_KINDS.map((k) => <option key={k} value={k}>{KINDS[k]}</option>)}</select></Field>
            <Field label="Formato"><select name="format" className={inputCls}><option value="">não se aplica</option>{FORMATS.map((f) => <option key={f}>{f}</option>)}</select></Field>
            <button className={buttonCls}>Criar rascunho</button>
          </form>
        </Card>
        <Card title="Imagem">
          {!cfg.ready ? (
            <p className="text-sm text-stone-600"><Badge tone="warn">Configuração pendente</Badge> Defina no servidor: {cfg.missing.join(", ")}.</p>
          ) : !canImage ? <p className="text-sm text-stone-600">Seu papel não solicita geração paga.</p> : (
            <form action={askImage} className="grid gap-3">
              <input type="hidden" name="brief_id" value={id} />
              <Field label="Formato"><select name="format" className={inputCls}>{FORMATS.map((f) => <option key={f}>{f}</option>)}</select></Field>
              <p className="text-sm text-stone-600">Modelo {cfg.model}. O preço é cobrado pela OpenAI por uso; o Radar não o calcula. Limite: {cfg.dailyLimit} por dia.</p>
              <label className="flex gap-2 text-sm"><input type="checkbox" name="cost" required /> Confirmo que é uma chamada paga.</label>
              <button className={buttonCls}>Pedir aprovação</button>
            </form>
          )}
          {approvals.map((a) => (
            <div key={a.id} className="mt-3 border-t border-stone-100 pt-2 text-sm">
              <p>{a.content.format}: {{ pending: "aguardando o proprietário", approved: "aprovado", rejected: "recusado", revoked: "substituído", used: "executado" }[a.status]}</p>
              {a.status === "pending" && <Link className="underline" href="/comando">Ver na Central de comando</Link>}
              {a.status === "approved" && cfg.ready && (
                <form action={runImage}>
                  <input type="hidden" name="brief_id" value={id} /><input type="hidden" name="approval_id" value={a.id} />
                  <button className={ghostCls}>Gerar agora</button>
                </form>
              )}
            </div>
          ))}
          {failures.map((f) => <p key={f.id} className="mt-2 text-sm text-red-900">Falha: {f.last_error}</p>)}
        </Card>
      </div>

      <h2 className="mb-2 mt-6 font-medium">Peças deste briefing</h2>
      {rows.length ? (
        <ul className="grid gap-2">
          {rows.map((a) => (
            <li key={a.id}><Link className="underline" href={`/estudio/${a.id}`}>{KINDS[kindOf(a)]} v{a.version}{a.format ? ` ${a.format}` : ""}</Link> <Badge>{STATUS[a.status]}</Badge></li>
          ))}
        </ul>
      ) : <Empty>Nenhuma peça ainda.</Empty>}
    </>
  );
}
