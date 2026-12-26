import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { COMMERCIAL, type Role } from "@/lib/roles";

type Step = { label: string; href: string; roles: Role[] };

/**
 * Caminho da origem à venda de uma oportunidade: origem, empresa, contato, funil, conversa, cotação,
 * pedido e atribuição. Só aparece o que existe e o que o papel pode abrir (a RLS filtra a leitura).
 */
export async function Trail({ db, ws, role, opportunityId, here }: {
  db: SupabaseClient; ws: string; role: Role; opportunityId: string | null | undefined; here: string;
}) {
  if (!opportunityId) return null;
  const one = async <T,>(table: string, cols: string, column = "opportunity_id", value: string = opportunityId) =>
    ((await db.from(table).select(cols).eq("workspace_id", ws).eq(column, value).limit(1)).data?.[0] ?? null) as T | null;
  const opp = await one<{ company_id: string | null; contact_id: string | null; event_id: string | null }>("opportunities", "company_id,contact_id,event_id", "id");
  if (!opp) return null;
  const [signal, conversation, quote] = await Promise.all([
    one<{ id: string }>("signals", "id"),
    one<{ id: string; phone: string }>("conversations", "id,phone"),
    one<{ id: string }>("quotes", "id"),
  ]);
  let order: { id: string } | null = null;
  if (quote) {
    const versions = ((await db.from("quote_versions").select("id").eq("workspace_id", ws).eq("quote_id", quote.id)).data ?? []) as { id: string }[];
    if (versions.length) {
      order = ((await db.from("production_orders").select("id").eq("workspace_id", ws)
        .in("quote_version_id", versions.map((v) => v.id)).limit(1)).data?.[0] ?? null) as { id: string } | null;
    }
  }
  const phone = conversation?.phone ?? "";
  const steps: (Step | false)[] = [
    !!opp.event_id && { label: "Evento de origem", href: `/radar/eventos/${opp.event_id}`, roles: COMMERCIAL },
    !!signal && { label: "Sinais", href: "/sinais", roles: COMMERCIAL },
    !!opp.company_id && { label: "Empresa", href: `/empresas/${opp.company_id}`, roles: COMMERCIAL },
    !!opp.contact_id && { label: "Contato", href: `/empresas/contatos/${opp.contact_id}`, roles: COMMERCIAL },
    { label: "Oportunidade", href: `/funil/${opportunityId}`, roles: COMMERCIAL },
    { label: "Atendimento", href: `/atendimento/${opportunityId}`, roles: COMMERCIAL },
    !!conversation && !phone.startsWith("mail:") && {
      label: "Conversa", href: phone.startsWith("web:") ? `/atendimento/webchat?id=${conversation.id}` : `/whatsapp/${conversation.id}`, roles: COMMERCIAL,
    },
    !!quote && { label: "Cotação", href: `/cotacoes/${quote.id}`, roles: [...COMMERCIAL, "finance"] },
    !!order && { label: "Pedido", href: `/producao/${order.id}`, roles: ["owner", "commercial_manager", "sales", "production", "finance", "partner"] },
    { label: "Atribuição", href: "/marketing", roles: ["owner", "commercial_manager", "media"] },
  ];
  const shown = steps.filter((s): s is Step => !!s && s.roles.includes(role));
  if (shown.length < 2) return null;
  return (
    <nav aria-label="Da origem à venda" className="mb-4">
      <ul className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        {shown.map((s) => (
          <li key={s.label}>
            {s.href === here ? <span aria-current="page" className="inline-block py-1 font-medium">{s.label}</span>
              : <Link className="inline-block py-1 underline" href={s.href}>{s.label}</Link>}
          </li>
        ))}
      </ul>
    </nav>
  );
}
