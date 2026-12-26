import Link from "next/link";
import { ghostCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL, NAV_GROUPS, ROLE_LABEL } from "@/lib/roles";
import { signOut } from "../login/actions";
import { LeadAlert } from "./lead-alert";
import { MainNav } from "./main-nav";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { role, workspace } = await requireContext();
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((n) => n.roles.includes(role)) }))
    .filter((g) => g.items.length);
  return (
    <div className="min-h-screen md:flex">
      <aside className="border-b border-stone-200 bg-white p-4 md:w-60 md:shrink-0 md:border-b-0 md:border-r">
        <p className="font-semibold">{workspace.name}</p>
        <p className="text-xs text-stone-600">{ROLE_LABEL[role]}</p>
        <Link href="/operacoes" className="mt-1 inline-block text-sm underline">Trocar empresa</Link>
        <MainNav groups={groups.map((g) => ({ label: g.label, items: g.items.map(({ href, label }) => ({ href, label })) }))} />
        <form action={signOut} className="mt-4"><button className={ghostCls}>Sair</button></form>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-8">
        {COMMERCIAL.includes(role) && <LeadAlert />}
        {children}
      </main>
    </div>
  );
}
