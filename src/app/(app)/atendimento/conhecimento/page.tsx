import Link from "next/link";
import { Badge, Card, Empty, Field, Flash, PageHeader, Pagination, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { PAGE_SIZE, orIlike, pageNumber, searchTerm } from "@/modules/crm/util";
import { approveKnowledge, deleteKnowledge, saveKnowledge } from "../actions";

type Entry = { id: string; topic: string; question: string | null; answer: string; audience: string; source: string; approved_at: string | null };
type Params = { ok?: string; erro?: string; q?: string; p?: string };

function Form({ e }: { e?: Entry }) {
  return (
    <form action={saveKnowledge} className="space-y-2">
      {e && <input type="hidden" name="id" value={e.id} />}
      <Field label="Assunto"><input name="topic" required maxLength={120} defaultValue={e?.topic} className={inputCls} /></Field>
      <Field label="Pergunta do cliente (opcional)"><input name="question" maxLength={300} defaultValue={e?.question ?? ""} className={inputCls} /></Field>
      <Field label="Resposta"><textarea name="answer" required rows={4} maxLength={4000} defaultValue={e?.answer} className={inputCls} /></Field>
      <Field label="Fonte (de onde vem a informação)"><input name="source" required maxLength={200} defaultValue={e?.source} className={inputCls} /></Field>
      <Field label="Quem pode ler">
        <select name="audience" defaultValue={e?.audience ?? "internal"} className={inputCls}>
          <option value="internal">Só a equipe (nunca vai ao cliente)</option>
          <option value="public">Pode ser enviada ao cliente</option>
        </select>
      </Field>
      <button className={buttonCls}>Salvar</button>
    </form>
  );
}

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const manager = role === "owner" || role === "commercial_manager";
  const page = pageNumber(sp.p);
  const term = searchTerm(sp.q);
  let query = supabase.from("knowledge_entries").select("id,topic,question,answer,audience,source,approved_at").eq("workspace_id", workspace.id);
  if (term) query = query.or(orIlike(["topic", "question", "answer"], term));
  const { data, error } = await query.order("topic").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (error) throw new Error(error.message);
  const entries = (data ?? []).slice(0, PAGE_SIZE) as Entry[];

  return (
    <>
      <PageHeader title="Base de conhecimento" hint="Só respostas públicas e aprovadas são usadas com o cliente.">
        <Link className={ghostCls} href="/atendimento">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex gap-2">
        <input name="q" defaultValue={sp.q} aria-label="Buscar" placeholder="Buscar" className={inputCls} />
        <button className={ghostCls}>Buscar</button>
      </form>
      {entries.length === 0 ? <Empty>Nenhuma resposta cadastrada.</Empty> : (
        <ul className="space-y-2">
          {entries.map((e) => (
            <li key={e.id} className="rounded-md border border-stone-200 bg-white p-3 text-sm">
              <p className="flex flex-wrap items-center gap-2">
                <strong>{e.topic}</strong>
                <Badge>{e.audience === "public" ? "Pública" : "Interna"}</Badge>
                <Badge tone={e.approved_at ? "good" : "warn"}>{e.approved_at ? "Aprovada" : "Aguardando aprovação"}</Badge>
              </p>
              {e.question && <p className="text-stone-600">{e.question}</p>}
              <p className="whitespace-pre-wrap">{e.answer}</p>
              <p className="text-xs text-stone-600">Fonte: {e.source}</p>
              {manager && (
                <div className="mt-2 space-y-2">
                  <form action={approveKnowledge}>
                    <input type="hidden" name="id" value={e.id} />
                    <input type="hidden" name="approve" value={e.approved_at ? "0" : "1"} />
                    <button className={ghostCls}>{e.approved_at ? "Retirar aprovação" : "Aprovar"}</button>
                  </form>
                  <details>
                    <summary className="cursor-pointer underline">Editar ou excluir</summary>
                    <Form e={e} />
                    <form action={deleteKnowledge} className="mt-2 flex flex-wrap items-center gap-2">
                      <input type="hidden" name="id" value={e.id} />
                      <label className="flex gap-1"><input type="checkbox" name="confirm" required /> Confirmo a exclusão</label>
                      <button className={ghostCls}>Excluir</button>
                    </form>
                  </details>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} hasNext={(data?.length ?? 0) > PAGE_SIZE} base={`/atendimento/conhecimento?${new URLSearchParams(sp.q ? { q: sp.q } : {})}`} />
      {manager && <div className="mt-4"><Card title="Nova resposta"><Form /></Card></div>}
    </>
  );
}
