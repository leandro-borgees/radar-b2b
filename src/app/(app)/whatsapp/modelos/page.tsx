import Link from "next/link";
import { Badge, Card, Empty, Field, Flash, PageHeader, Pagination, Table, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { TEMPLATE_COLS, must, type Template } from "@/modules/whatsapp/context";
import { renderTemplate } from "@/modules/whatsapp/send";
import { approveTemplate, createTemplate, syncTemplates } from "../actions";

const SIZE = 20;

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; q?: string; tipo?: string; p?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const page = Math.max(1, Number(sp.p) || 1);
  let query = supabase.from("message_templates").select(TEMPLATE_COLS).eq("workspace_id", workspace.id).order("name")
    .range((page - 1) * SIZE, page * SIZE);
  if (sp.q) query = query.ilike("name", `%${sp.q.replace(/[%_\\]/g, "\\$&")}%`);
  if (sp.tipo === "quick_reply" || sp.tipo === "provider_template") query = query.eq("kind", sp.tipo);
  const rows = (must(await query) ?? []) as Template[];
  const manager = role === "owner" || role === "commercial_manager";
  const base = "/whatsapp/modelos?" + new URLSearchParams({ q: sp.q ?? "", tipo: sp.tipo ?? "" }).toString();
  return (
    <>
      <PageHeader title="Modelos e respostas rápidas" hint="Modelos da Meta precisam de aprovação interna e da Meta">
        <div className="flex gap-2">
          {manager && <form action={syncTemplates}><button className={ghostCls}>Atualizar status na Meta</button></form>}
          <Link className={ghostCls} href="/whatsapp">Voltar</Link>
        </div>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <Field label="Buscar"><input name="q" defaultValue={sp.q} className={inputCls} /></Field>
        <Field label="Tipo">
          <select name="tipo" defaultValue={sp.tipo ?? ""} className={inputCls}>
            <option value="">Todos</option><option value="quick_reply">Resposta rápida</option><option value="provider_template">Modelo da Meta</option>
          </select>
        </Field>
        <button className={buttonCls}>Filtrar</button>
      </form>
      {rows.length === 0 ? <Empty>Nenhum modelo.</Empty> : (
        <Table head={["Nome", "Tipo", "Prévia", "Situação", ""]}>
          {rows.slice(0, SIZE).map((t) => (
            <tr key={t.id}>
              <td>{t.name}<br /><span className="text-xs text-muted">{t.language} · {t.category}</span></td>
              <td>{t.kind === "quick_reply" ? "Resposta rápida" : "Modelo da Meta"}</td>
              <td className="max-w-sm whitespace-pre-wrap">{renderTemplate(t.body, ["Maria", "exemplo 2", "exemplo 3"])}</td>
              <td>
                <Badge tone={t.internal_approved_at ? "good" : "warn"}>{t.internal_approved_at ? "Aprovado internamente" : "Rascunho"}</Badge>
                {t.kind === "provider_template" && <p><Badge tone={t.provider_status === "APPROVED" ? "good" : "warn"}>Meta: {t.provider_status ?? "não consultado"}</Badge></p>}
              </td>
              <td>
                {manager && (
                  <form action={approveTemplate}>
                    <input type="hidden" name="id" value={t.id} />
                    <input type="hidden" name="approve" value={t.internal_approved_at ? "" : "1"} />
                    <button className={ghostCls}>{t.internal_approved_at ? "Revogar" : "Aprovar"}</button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={rows.length > SIZE} base={base} />
      {manager && (
        <details className="mt-6 max-w-lg">
          <summary className="cursor-pointer text-sm font-semibold text-ink">+ Novo modelo</summary>
          <div className="mt-3"><Card>
            <form action={createTemplate} className="space-y-2">
              <Field label="Nome (igual ao da Meta, se for modelo)"><input name="name" required className={inputCls} /></Field>
              <Field label="Tipo">
                <select name="kind" className={inputCls}><option value="quick_reply">Resposta rápida</option><option value="provider_template">Modelo da Meta</option></select>
              </Field>
              <Field label="Categoria"><select name="category" className={inputCls}><option value="utility">Atendimento (utility)</option><option value="marketing">Marketing</option></select></Field>
              <Field label="Idioma (código da Meta, ex.: pt_BR para português do Brasil)"><input name="language" defaultValue="pt_BR" className={inputCls} /></Field>
              <Field label="Texto (use {{1}}, {{2}}... para os dados que mudam, como o nome)"><textarea name="body" required rows={4} className={inputCls} /></Field>
              <button className={buttonCls}>Salvar</button>
            </form>
          </Card></div>
        </details>
      )}
    </>
  );
}
