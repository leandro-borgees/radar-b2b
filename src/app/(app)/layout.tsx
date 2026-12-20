import Link from "next/link";
import { buttonCls, ghostCls, inputCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { NAV, ROLE_LABEL } from "@/lib/roles";
import { signOut, switchWorkspace } from "../login/actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { role, workspace, workspaces } = await requireContext();
  const items = NAV.filter((n) => n.roles.includes(role));
  return (
    <div className="min-h-screen md:flex">
      <aside className="border-b border-stone-200 bg-white p-4 md:w-60 md:shrink-0 md:border-b-0 md:border-r">
        <p className="font-semibold">{workspace.name}</p>
        <p className="text-xs text-stone-600">{ROLE_LABEL[role]}</p>
        {workspaces.length > 1 && (
          <form action={switchWorkspace} className="mt-2 flex gap-2">
            <select name="workspace" defaultValue={workspace.id} className={inputCls} aria-label="Operação">
              {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
            <button className={buttonCls}>Ir</button>
          </form>
        )}
        <nav aria-label="Principal" className="mt-4 flex gap-1 overflow-x-auto md:flex-col">
          {items.map((n) => <Link key={n.href} href={n.href} className="whitespace-nowrap rounded-md px-3 py-2 text-sm hover:bg-stone-100">{n.label}</Link>)}
        </nav>
        <form action={signOut} className="mt-4"><button className={ghostCls}>Sair</button></form>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-8">{children}</main>
    </div>
  );
}
