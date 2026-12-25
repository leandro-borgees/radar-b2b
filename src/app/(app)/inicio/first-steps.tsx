import Link from "next/link";
import { Badge, Card } from "@/components/ui";
import type { requireContext } from "@/lib/auth";

type Ctx = Awaited<ReturnType<typeof requireContext>>;
type State = "done" | "partial" | "pending" | "unknown";
const BADGE = {
  done: ["good", "Feito"], partial: ["warn", "Incompleto"], pending: ["neutral", "Pendente"], unknown: ["bad", "Não foi possível verificar"],
} as const;

type Count = { count: number | null; error: unknown };
const has = (r: Count): State => (r.error || r.count === null ? "unknown" : r.count > 0 ? "done" : "pending");

/** Só para proprietário e gestão. */
export async function FirstSteps({ supabase, workspace }: Pick<Ctx, "supabase" | "workspace">) {
  const head = { count: "exact" as const, head: true };
  const ws = workspace.id;
  const [opportunities, companies, products, members] = await Promise.all([
    supabase.from("opportunities").select("id", head).eq("workspace_id", ws),
    supabase.from("companies").select("id", head).eq("workspace_id", ws),
    supabase.from("products").select("id", head).eq("workspace_id", ws).eq("published", true),
    supabase.from("memberships").select("id", head).eq("workspace_id", ws).is("revoked_at", null),
  ]);
  if ((opportunities.count ?? 0) > 0) return null;

  const brand = workspace.brand ?? {};
  const team: State = has(members) === "done" && (members.count ?? 0) < 2 ? "pending" : has(members);
  const steps: { title: string; state: State; detail: string; href: string }[] = [
    { title: "Dados da operação", state: brand.contact_email || brand.contact_phone ? "done" : "pending",
      detail: "Informe e-mail ou telefone de contato e revise as regras comerciais.", href: "/configuracoes/operacao" },
    { title: "Seus clientes", state: has(companies), detail: `${companies.count ?? "?"} empresa(s). Importe por planilha.`, href: "/reativacao/importar" },
    { title: "Catálogo de brindes", state: has(products), detail: `${products.count ?? "?"} produto(s) publicado(s).`, href: "/catalogo" },
    { title: "Equipe", state: team, detail: `${members.count ?? "?"} pessoa(s) com acesso.`, href: "/configuracoes/equipe" },
    { title: "Primeira oportunidade", state: has(opportunities), detail: "Localize empresas, ou crie pela página de uma empresa ou pelo radar de eventos.", href: "/empresas/localizar" },
  ];
  return (
    <div className="mb-4">
      <Card title="Primeiros passos">
        <ol className="space-y-2 text-sm">
          {steps.map((s, i) => (
            <li key={s.title} className="flex flex-wrap items-baseline gap-2 border-t border-stone-100 pt-2">
              <Link className="font-medium underline" href={s.href}>{i + 1}. {s.title}</Link>
              <Badge tone={BADGE[s.state][0]}>{BADGE[s.state][1]}</Badge>
              <span className="text-stone-600">{s.detail}</span>
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
