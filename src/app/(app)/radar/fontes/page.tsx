import Link from "next/link";
import { Badge, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { Tabs } from "../parts";
import { KIND_LABEL, SourceForm, type Source } from "./form";

const SIZE = 20;
const HEALTH: Record<string, string> = { never_run: "Ainda não executada", ok: "Saudável", error: "Com erro", disabled: "Parada por bloqueio" };
// Candidata: os termos não tratam de coleta automática; sem permissão clara, entra como importação.
const REVESTIR: Source = {
  name: "Expo Revestir (candidata)", kind: "import", url: "https://www.exporevestir.com.br/expositores/lista",
  terms_url: "https://www.exporevestir.com.br/politica-de-privacidade", collection_allowed: false,
  segment: "Revestimentos e construção", region: "São Paulo",
  config: { next_step: "Pedir autorização ao organizador; até lá, registrar ou importar manualmente" },
};

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; p?: string; sugestao?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const page = Math.max(1, Number(params.p) || 1);
  let query = supabase.from("event_sources").select("*").eq("workspace_id", workspace.id).order("name").order("id")
    .range((page - 1) * SIZE, page * SIZE);
  if (params.q) query = query.ilike("name", `%${params.q.replace(/[\\%_]/g, "\\$&")}%`);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const canEdit = role === "owner" || role === "commercial_manager";
  return (
    <>
      <PageHeader title="Fontes" hint="Só há coleta automática com permissão registrada" />
      <Tabs />
      <Flash params={params} />
      <form className="mb-4 flex gap-2">
        <input className={inputCls} name="q" defaultValue={params.q} placeholder="Buscar fonte" aria-label="Buscar fonte" />
        <button className={ghostCls}>Buscar</button>
      </form>
      {!data.length ? <Empty>Nenhuma fonte cadastrada.</Empty> : (
        <ul className="space-y-2">
          {data.slice(0, SIZE).map((s) => (
            <li key={s.id}>
              <Link href={`/radar/fontes/${s.id}`} className="block rounded-lg border border-stone-200 bg-white p-3 text-sm">
                <p className="font-medium">{s.name}</p>
                <p className="text-stone-600">{KIND_LABEL[s.kind]} · {s.segment ?? "sem segmento"} · {s.region ?? "sem região"} · última execução {date(s.last_run_at, workspace.timezone)}</p>
                <p className="mt-1">
                  <Badge tone={!s.collection_allowed || s.health === "never_run" ? "neutral" : s.health === "ok" ? "good" : "bad"}>
                    {s.collection_allowed ? HEALTH[s.health] : "Coleta desligada"}
                  </Badge>
                </p>
                {s.last_error && <p className="text-red-900">{s.last_error}</p>}
                {s.config?.next_step && <p>Próximo passo: {s.config.next_step}</p>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} hasNext={data.length > SIZE} base={`/radar/fontes?${new URLSearchParams({ q: params.q ?? "" })}`} />
      {canEdit && (
        <div className="mt-6 space-y-3">
          <Link className={ghostCls} href="/radar/fontes?sugestao=revestir">Preencher com a candidata Expo Revestir</Link>
          <Card title="Nova fonte"><SourceForm key={params.sugestao ?? "nova"} source={params.sugestao === "revestir" ? REVESTIR : undefined} /></Card>
        </div>
      )}
    </>
  );
}
