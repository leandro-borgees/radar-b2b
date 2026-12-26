import { buttonCls, Card, ghostCls, inputCls } from "@/components/ui";
import { CHANNEL_LABEL, type Channel } from "@/modules/maintenance/emergency";
import { setEmergency } from "./actions";

/** Só o proprietário vê este cartão; a ação e o banco conferem o papel de novo. */
export function EmergencyCard({ state, held }: { state: { available: boolean; channels: Channel[] }; held: number }) {
  const active = state.channels.length > 0;
  return (
    <div id="emergencia">
      <Card title="Pausa de emergência">
        {!state.available ? <p className="text-sm">Indisponível: aplique a migração 0026 no banco.</p> : (
          <>
            <p className="mb-2 text-sm text-stone-600">
              Bloqueia todo envio e alteração externa, inclusive o que for pedido à mão. Leituras, rascunhos e avisos ao dono continuam.
              Campanhas que já estão no ar continuam gastando: pause na plataforma de anúncios.
            </p>
            <p className="mb-2 text-sm font-medium">
              {active ? `Bloqueado agora: ${state.channels.map((c) => CHANNEL_LABEL[c]).join(", ")}.` : "Nenhum canal bloqueado."}
              {held > 0 && ` Trabalhos retidos: ${held}.`}
            </p>
            <form action={setEmergency} className="space-y-2">
              <fieldset className="space-y-1">
                <legend className="text-sm">Canais a bloquear</legend>
                {Object.entries(CHANNEL_LABEL).map(([value, label]) => (
                  <label key={value} className="flex gap-2 text-sm">
                    <input type="checkbox" name="channel" value={value} defaultChecked={active ? state.channels.includes(value as Channel) : value === "all"} />
                    {label}
                  </label>
                ))}
              </fieldset>
              <label className="block text-sm">Motivo (opcional)<input name="reason" maxLength={500} className={inputCls} /></label>
              <label className="flex gap-2 text-sm"><input type="checkbox" name="confirm" required />Confirmo a mudança na pausa de emergência</label>
              <div className="flex flex-wrap gap-2">
                <button className="rounded-md bg-red-800 px-4 py-2 text-sm font-medium text-white hover:bg-red-900">
                  {active ? "Aplicar canais marcados" : "Ligar pausa de emergência"}
                </button>
                {active && <button name="mode" value="resume" className={buttonCls}>Retomar tudo</button>}
                {!active && held > 0 && <button name="mode" value="resume" className={ghostCls}>Revisar retidos</button>}
              </div>
            </form>
          </>
        )}
      </Card>
    </div>
  );
}
