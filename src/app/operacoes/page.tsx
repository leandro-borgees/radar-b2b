import { ghostCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { signOut, switchWorkspace } from "../login/actions";

/** Escolha da empresa em que se vai atuar. Lista só os vínculos do próprio usuário. */
export default async function Page() {
  const { workspaces } = await requireContext();
  return (
    <main className="mx-auto max-w-sm p-8">
      <h1 className="mb-1 text-2xl font-semibold">Radar B2B</h1>
      <p className="mb-4 text-sm text-stone-600">Em qual empresa você vai atuar?</p>
      <form action={switchWorkspace} className="space-y-2">
        {workspaces.map((w) => (
          <button key={w.id} name="workspace" value={w.id}
            className="block w-full rounded-lg border border-stone-200 bg-white p-4 text-left font-medium hover:bg-stone-100">
            {w.name}
          </button>
        ))}
      </form>
      <form action={signOut} className="mt-4"><button className={ghostCls}>Sair</button></form>
    </main>
  );
}
