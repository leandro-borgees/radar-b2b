import { requireContext } from "@/lib/auth";
import { toCsv } from "@/modules/crm/util";
import { KINDS, templateHeader, type Kind } from "@/modules/reactivation/mapping";

const FILE: Record<Kind, string> = { protected: "carteira-protegida", accounts: "clientes", contacts: "contatos", orders: "pedidos" };

/** Modelo só com o cabeçalho: uma linha de exemplo seria importada como dado real. */
export async function GET(request: Request) {
  await requireContext(["owner", "commercial_manager"]);
  const asked = new URL(request.url).searchParams.get("tipo");
  const kind = KINDS.find((k) => k === asked) ?? "accounts";
  return new Response(toCsv(templateHeader(kind), []), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="modelo-${FILE[kind]}.csv"`,
    },
  });
}
