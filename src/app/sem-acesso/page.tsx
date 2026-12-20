import { signOut } from "../login/actions";
import { buttonCls } from "@/components/ui";

export default function Page() {
  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="text-xl font-semibold">Sem acesso a uma operação</h1>
      <p className="mt-2 text-sm">Peça um convite ao proprietário do workspace.</p>
      <form action={signOut}><button className={buttonCls + " mt-4"}>Sair</button></form>
    </main>
  );
}
