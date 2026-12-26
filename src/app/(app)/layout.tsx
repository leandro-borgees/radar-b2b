import Link from "next/link";
import { ghostCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL, NAV_GROUPS, ROLE_LABEL } from "@/lib/roles";
import { signOut } from "../login/actions";
import { LeadAlert } from "./lead-alert";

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
        <nav aria-label="Principal" className="mt-4 flex gap-1 overflow-x-auto md:flex-col">
          {groups.map((g) => (
            <div key={g.label} className="flex gap-1 md:mb-2 md:flex-col">
              <p className="hidden px-3 pt-1 text-xs font-medium uppercase tracking-wide text-stone-500 md:block">{g.label}</p>
              {g.items.map((n) => <Link key={n.href} href={n.href} className="whitespace-nowrap rounded-md px-3 py-1.5 text-sm hover:bg-stone-100">{n.label}</Link>)}
            </div>
          ))}
        </nav>
        <form action={signOut} className="mt-4"><button className={ghostCls}>Sair</button></form>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-8">
        {COMMERCIAL.includes(role) && <LeadAlert />}
        {children}
      </main>
    </div>
  );
}
