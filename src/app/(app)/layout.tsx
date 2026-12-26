import Link from "next/link";
import { ghostCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL, NAV_GROUPS, ROLE_LABEL } from "@/lib/roles";
import { signOut } from "../login/actions";
import { LeadAlert } from "./lead-alert";
import { MainNav } from "./main-nav";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { supabase, role, workspace } = await requireContext();
  // Alertas internos abertos (cron/fila). Falha na contagem não derruba a tela.
  const alerts = role === "owner" || role === "commercial_manager"
    ? (await supabase.from("tasks").select("id", { count: "exact", head: true }).eq("workspace_id", workspace.id)
      .eq("kind", "system_alert").is("done_at", null)).count ?? 0 : 0;
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((n) => n.roles.includes(role)) }))
    .filter((g) => g.items.length);
  return (
    <div className="min-h-screen md:flex">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2">Pular para o conteúdo</a>
      <aside className="border-b border-stone-200 bg-white p-4 md:w-60 md:shrink-0 md:border-b-0 md:border-r">
        <p className="font-semibold">{workspace.name}</p>
        <p className="text-xs text-stone-600">{ROLE_LABEL[role]}</p>
        <Link href="/operacoes" className="mt-1 inline-block text-sm underline">Trocar empresa</Link>
        <MainNav groups={groups.map((g) => ({ label: g.label, items: g.items.map(({ href, label }) => ({ href, label })) }))} />
        <form action={signOut} className="mt-4"><button className={ghostCls}>Sair</button></form>
      </aside>
      <main id="conteudo" tabIndex={-1} className="min-w-0 flex-1 p-4 md:p-8">
        {COMMERCIAL.includes(role) && <LeadAlert />}
        {alerts > 0 && (
          <p role="status" className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
            {alerts} alerta(s) do sistema. <Link className="underline" href="/configuracoes/saude">Ver saúde do sistema</Link>
          </p>
        )}
        {children}
      </main>
    </div>
  );
}
