import { buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { ensureStages } from "@/modules/crm/service";
import { stageByKey } from "@/modules/crm/stages";
import { Back } from "../back";
import { stageAction } from "./actions";

const KIND = { open: "Em andamento", won: "Ganho", lost: "Perda", repurchase: "Recompra" };
const Kinds = ({ value }: { value?: string }) => (
  <select className={inputCls} name="kind" defaultValue={value ?? "open"}>
    {Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
);

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const stages = await ensureStages(supabase, workspace.id);
  const qualified = stageByKey(stages, "qualified");
  return (
    <>
      <PageHeader title="Etapas do funil" hint={qualified && `"${qualified.name}" mede conversões: não pode ser removida nem mudar de tipo`}><Back /></PageHeader>
      <Flash params={await searchParams} />
      {!stages.length && <Empty>Nenhuma etapa. Comece por uma etapa em andamento.</Empty>}
      <ol className="space-y-2">
        {stages.map((s, i) => (
          <li key={s.id}><Card>
            <form action={stageAction} className="grid gap-2 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
              <input type="hidden" name="id" value={s.id} />
              <Field label={`Etapa ${i + 1}`}><input className={inputCls} name="name" defaultValue={s.name} readOnly={s.id === qualified?.id && !s.key} required /></Field>
              <Field label="Tipo"><Kinds value={s.kind} /></Field>
              <div className="flex flex-wrap gap-1">
                <button className={buttonCls} name="op" value="save">Salvar</button>
                <button className={ghostCls} name="op" value="up" disabled={i === 0}>Subir</button>
                <button className={ghostCls} name="op" value="down" disabled={i === stages.length - 1}>Descer</button>
                <button className={ghostCls} name="op" value="delete">Remover</button>
              </div>
            </form>
          </Card></li>
        ))}
      </ol>
      <div className="mt-4"><Card title="Nova etapa">
        <form action={stageAction} className="grid gap-2 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
          <Field label="Nome"><input className={inputCls} name="name" required /></Field>
          <Field label="Tipo"><Kinds /></Field>
          <button className={buttonCls} name="op" value="add">Adicionar</button>
        </form>
      </Card></div>
    </>
  );
}
