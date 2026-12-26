import { Badge, buttonCls, Card, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { errorText } from "@/modules/marketing/deliveries";
import { listPages, socialConnection, userToken } from "@/modules/marketing/meta-social";
import { liveSocial } from "@/modules/marketing/social-adapter";
import { Back } from "../../back";
import { disconnectAction, selectPageAction } from "./actions";

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; escolher?: string }> }) {
  const sp = await searchParams;
  const { workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const db = adminClient();
  const conn = await socialConnection(db, workspace.id);
  const owner = role === "owner";
  const connected = conn?.status === "connected";
  const configured = Boolean(process.env.META_APP_ID && process.env.META_APP_SECRET);
  let pages: { id: string; name: string; instagram_business_account?: { username?: string } }[] = [], problem = "";
  if (owner && connected && (sp.escolher || !conn!.config.pageId)) {
    try { pages = await listPages(fetch, await userToken(db, conn!)); } catch (e) { problem = errorText(e); }
  }
  return (
    <>
      <PageHeader title="Facebook e Instagram" hint="Publicação oficial pela API da Meta, separada da conexão de anúncios. Cada postagem exige autorização própria."><Back /></PageHeader>
      <Flash params={sp} />
      {!liveSocial() && <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">Publicação por API desligada (ALLOW_LIVE_SOCIAL): nada é postado. A exportação manual continua.</p>}
      <Card title="Conta">
        <div className="space-y-2 text-sm">
          <p><Badge tone={connected ? "good" : conn?.status === "error" ? "bad" : "warn"}>{connected ? "Conectada" : conn?.status === "error" ? "Com erro" : configured ? "Não conectada" : "Não configurada"}</Badge></p>
          {conn?.last_error && <p className="text-red-900">{conn.last_error}</p>}
          {connected && <p>Página: {conn.config.pageName ?? "não escolhida"} · Instagram: {conn.config.igUsername ?? "sem conta profissional ligada"}</p>}
          {problem && <p role="alert" className="text-red-900">{problem}</p>}
          {!!pages.length && (
            <form action={selectPageAction} className="flex flex-wrap gap-2">
              <select name="page_id" aria-label="Página" className={inputCls}>
                {pages.map((p) => <option key={p.id} value={p.id}>{p.name}{p.instagram_business_account ? ` (Instagram ${p.instagram_business_account.username ?? ""})` : ""}</option>)}
              </select>
              <button className={buttonCls}>Usar esta Página</button>
            </form>
          )}
          <div className="flex flex-wrap gap-2">
            {owner && configured && <a className={connected ? ghostCls : buttonCls} href="/api/oauth/social">{connected ? "Autorizar de novo" : "Conectar"}</a>}
            {owner && connected && conn!.config.pageId && !pages.length && <a className={ghostCls} href="?escolher=1">Trocar Página</a>}
            {owner && connected && <form action={disconnectAction}><button className={ghostCls}>Desconectar</button></form>}
          </div>
        </div>
      </Card>
    </>
  );
}
