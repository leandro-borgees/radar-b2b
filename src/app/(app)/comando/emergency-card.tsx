import { Badge, buttonCls, Card, ghostCls, inputCls } from "@/components/ui";
import { date } from "@/lib/format";
import { PLATFORM_HELP, type PauseRow, type PauseState } from "@/modules/ads/emergency-pause";
import { CHANNEL_LABEL, covers, type Channel } from "@/modules/maintenance/emergency";
import { Submit } from "../assistente/submit";
import { pauseAdsNow, setEmergency } from "./actions";

const PAUSE_LABEL: Record<PauseState, [string, "good" | "warn" | "bad" | "neutral"]> = {
  paused: ["Pausada e conferida", "good"], uncertain: ["Sem confirmação", "warn"],
  failed: ["Não foi possível pausar", "bad"], none: ["Ainda não conferida: pode estar gastando", "neutral"],
};

/** Campanhas publicadas durante a parada de anúncios: o que se sabe de cada uma e como pausar. */
function LiveCampaigns({ rows, timeZone }: { rows: PauseRow[]; timeZone: string }) {
  return (
    <div className="mt-4 border-t border-stone-100 pt-3 text-sm">
      <h3 className="font-medium">Campanhas no ar</h3>
      <p className="mb-2 text-stone-600">
        A parada não pausa campanha sozinha. Aqui entram só as publicadas pelo Radar: as criadas direto na plataforma precisam ser pausadas lá.
        Retomar a parada não reativa nenhuma.
      </p>
      {!rows.length ? <p>Nenhuma campanha publicada pelo Radar.</p> : (
        <>
          <ul className="mb-3 divide-y divide-stone-100">
            {rows.map((r) => (
              <li key={r.campaignId} className="py-2 break-words">
                <span className="font-medium">{r.name}</span> <Badge tone={PAUSE_LABEL[r.state][1]}>{PAUSE_LABEL[r.state][0]}</Badge>
                <p className="text-stone-600">
                  ID na plataforma: {r.externalId ?? "não informado"}{r.at && ` · conferência de ${date(r.at, timeZone)}`}
                </p>
                {r.detail && <p>{r.detail}</p>}
                {(r.state === "failed" || r.state === "uncertain") && <p className="font-medium">{PLATFORM_HELP[r.channel]}</p>}
              </li>
            ))}
          </ul>
          <form action={pauseAdsNow} className="space-y-2">
            <label className="flex gap-2">
              <input type="checkbox" name="confirm" required />
              Autorizo pausar agora as campanhas listadas. O Radar registra, para cada uma, uma autorização só de pausa válida por 15 minutos.
            </label>
            <Submit pending="Pausando e conferindo...">Pausar campanhas no ar</Submit>
          </form>
        </>
      )}
    </div>
  );
}

/** Só o proprietário vê este cartão; a ação e o banco conferem o papel de novo. */
export function EmergencyCard({ state, held, campaigns, timeZone }: {
  state: { available: boolean; channels: Channel[] }; held: number; campaigns: PauseRow[]; timeZone: string;
}) {
  const active = state.channels.length > 0;
  return (
    <div id="emergencia">
      <Card title="Pausa de emergência">
        {!state.available ? <p className="text-sm">Indisponível: aplique a migração 0026 no banco.</p> : (
          <>
            <p className="mb-2 text-sm text-stone-600">
              Bloqueia todo envio e alteração externa, inclusive o que for pedido à mão (menos pausar campanha, que reduz gasto). Leituras, rascunhos e avisos ao dono continuam.
              Campanhas que já estão no ar continuam gastando até serem pausadas: com os anúncios bloqueados, o botão para pausá-las aparece abaixo.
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
            {covers(state.channels, "ads") && <LiveCampaigns rows={campaigns} timeZone={timeZone} />}
          </>
        )}
      </Card>
    </div>
  );
}
