import Link from "next/link";
import { IconBell } from "@/components/icons";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL, NAV, NAV_GROUPS, ROLE_LABEL } from "@/lib/roles";
import { signOut } from "../login/actions";
import { GlobalSearch } from "./global-search";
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
  const groupsForNav = groups.map((g) => ({ label: g.label, items: g.items.map(({ href, label }) => ({ href, label })) }));
  // Grupo de cada rota (igual ao da sidebar); o que não está em nenhum grupo (ex.: Carteira,
  // fora do menu) entra em "Outras telas" — ainda achável pela busca, só não no menu.
  const groupOf = new Map(NAV_GROUPS.flatMap((g) => g.items.map((n) => [n.href, g.label] as const)));
  const searchEntries = NAV.filter((n) => n.roles.includes(role))
    .map(({ href, label }) => ({ href, label, group: groupOf.get(href) ?? "Outras telas" }));

  return (
    <div className="min-h-screen bg-bg md:flex">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-control focus:bg-surface focus:px-3 focus:py-2">Pular para o conteúdo</a>
      {/* No celular o shell fica só na barra inferior (MainNav) + busca do header — marca e troca de
          empresa são conteúdo de desktop, pra não comer a primeira tela (correção pós-merge). */}
      <aside className="md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:overflow-y-auto md:bg-gradient-to-b md:from-cofre md:to-cofre-deep md:p-3.5 md:text-gelo">
        <div className="hidden md:block">
          <div className="flex items-center gap-2.5 pb-3">
            <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-[11px] bg-gold text-sm font-extrabold text-cofre shadow-gold">R</span>
            <div className="leading-tight">
              <b className="block text-[15px] font-bold tracking-tight text-white">Radar B2B</b>
              <span className="text-xs text-gelo/70">Brindes que vendem</span>
            </div>
          </div>
          <Link href="/operacoes" className="mb-1 flex w-full items-center gap-2 rounded-control border border-gelo/15 bg-gelo/[.07] px-3 py-2 text-left text-sm hover:border-gold-line/60">
            <span className="leading-tight">
              <b className="block text-[13.5px] font-semibold text-white">{workspace.name}</b>
              <span className="text-xs text-gelo/70">{ROLE_LABEL[role]} · trocar empresa</span>
            </span>
          </Link>
        </div>
        <MainNav groups={groupsForNav} signOutAction={signOut} workspaceName={workspace.name} roleLabel={ROLE_LABEL[role]} />
        <form action={signOut} className="mt-4 hidden md:block">
          <button className="inline-flex items-center justify-center gap-2 rounded-full border border-gelo/15 bg-gelo/[.07] px-3 py-2 text-sm text-gelo/85 hover:bg-gelo/10 hover:text-white">Sair</button>
        </form>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-line bg-bg/90 px-5 py-3 backdrop-blur">
          <GlobalSearch entries={searchEntries} />
          <div className="ml-auto flex items-center gap-2.5">
            {alerts > 0 && (
              <Link href="/configuracoes/saude" aria-label={`${alerts} alerta(s) do sistema`}
                className="relative grid h-9 w-9 place-items-center rounded-full border border-line bg-surface text-ink2 hover:border-line2">
                <IconBell />
                <span aria-hidden="true" className="absolute right-2 top-2 h-2 w-2 rounded-full border-2 border-surface bg-amber" />
              </Link>
            )}
            <span aria-hidden="true" className="grid h-8 w-8 place-items-center rounded-full bg-cofre-deep text-xs font-bold text-gelo">
              {ROLE_LABEL[role].slice(0, 2).toUpperCase()}
            </span>
          </div>
        </header>
        <main id="conteudo" tabIndex={-1} className="mx-auto max-w-[1240px] min-w-0 p-5 pb-24 md:p-8 md:pb-8">
          {COMMERCIAL.includes(role) && <LeadAlert />}
          {children}
        </main>
      </div>
    </div>
  );
}
