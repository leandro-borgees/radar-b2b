import { buttonCls, inputCls } from "@/components/ui";
import { LOSS_REASONS } from "./util";

export function StageMove({ action, id, current, stages, back }: {
  action: (f: FormData) => Promise<void>; id: string; current: string; back?: string;
  stages: { id: string; name: string; kind: string }[];
}) {
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      {back && <input type="hidden" name="back" value={back} />}
      <select className={inputCls} name="stage_id" defaultValue={current} aria-label="Etapa">
        {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <details>
        <summary className="cursor-pointer text-xs text-stone-600">Motivo (obrigatório na perda)</summary>
        <div className="mt-2 space-y-2">
          <select className={inputCls} name="loss_reason" aria-label="Motivo da perda"><option value="">Outro</option>
            {LOSS_REASONS.map((r) => <option key={r}>{r}</option>)}</select>
          <input className={inputCls} name="loss_detail" placeholder="Detalhe" aria-label="Detalhe da perda" />
        </div>
      </details>
      <button className={buttonCls + " w-full"}>Mover</button>
    </form>
  );
}
