import { requireContext } from "@/lib/auth";
import { today } from "@/lib/format";
import { audit } from "@/modules/crm/server";
import { toCsv } from "@/modules/crm/util";

const EXPORTS = {
  empresas: { table: "companies", cols: ["name", "document", "domain", "city", "state", "aliases", "created_at", "cnae", "segment", "site_url", "zone"],
    head: ["Nome", "Documento", "Domínio", "Cidade", "UF", "Outros nomes", "Criado em", "CNAE", "Segmento", "Site", "Zona"] },
  contatos: { table: "contacts", cols: ["name", "job_title", "email", "phone", "source", "whatsapp_permission", "permission_source", "permission_at", "kind", "department", "status", "validation_level", "confidence"],
    head: ["Nome", "Cargo", "E-mail", "Telefone", "Origem", "Permissão WhatsApp", "Origem da permissão", "Data da permissão", "Tipo", "Departamento", "Estado", "Nível de validação", "Confiança"] },
} as const;

export async function GET(request: Request) {
  const ctx = await requireContext(["owner", "commercial_manager"]);
  const kind = new URL(request.url).searchParams.get("tipo") === "contatos" ? "contatos" : "empresas";
  const { table, cols, head } = EXPORTS[kind];
  const rows: unknown[][] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await ctx.supabase.from(table).select(cols.join(",")).eq("workspace_id", ctx.workspace.id)
      .order("id").range(from, from + 999);
    if (error) return new Response("Falha ao exportar.", { status: 500 });
    for (const r of data as unknown as Record<string, unknown>[]) rows.push(cols.map((c) => r[c]));
    if (data.length < 1000) break;
  }
  await audit(ctx, "export_csv", table, null, { linhas: rows.length });
  return new Response(toCsv([...head], rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8", "cache-control": "no-store",
      "content-disposition": `attachment; filename="${kind}-${today(ctx.workspace.timezone)}.csv"`,
    },
  });
}
