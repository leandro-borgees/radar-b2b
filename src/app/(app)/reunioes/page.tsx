import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { BASIS, missingTable } from "@/modules/meetings/service";
import { likeTerm } from "@/modules/sales/db";
import { newMeeting } from "./actions";
import { STATUS } from "./status";

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; q?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  let query = supabase.from("meetings").select("id,title,held_on,status").eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false }).limit(50);
  if (sp.q) query = query.ilike("search_text", likeTerm(sp.q));
  const [meetings, opportunities] = await Promise.all([
    query,
    supabase.from("opportunities").select("id,title").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(200),
  ]);
  if (missingTable(meetings.error)) return <><PageHeader title="Reuniões" /><Empty>Aplique a migração 0039 para registrar reuniões.</Empty></>;
  if (meetings.error) throw new Error(meetings.error.message);
  return (
    <>
      <PageHeader title="Reuniões" hint="Da transcrição às tarefas, com revisão antes de tudo." />
      <Flash params={sp} />
      <div className="mb-6">
        <Card title="Registrar reunião">
          <form action={newMeeting} className="grid gap-2 text-sm sm:grid-cols-2">
            <label>Título<input className={inputCls} name="title" required maxLength={160} /></label>
            <label>Data<input className={inputCls} type="date" name="held_on" required defaultValue={today(workspace.timezone)} /></label>
            <label>Oportunidade
              <select className={inputCls} name="opportunity_id"><option value="">Sem vínculo</option>
                {opportunities.data?.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label>
            <label>Finalidade<input className={inputCls} name="purpose" required maxLength={300} defaultValue="Levantar o pedido e os próximos passos" /></label>
            <label>Participantes (só os necessários)<input className={inputCls} name="participants" maxLength={500} /></label>
            <label>Guardar por (dias)<input className={inputCls} type="number" name="retention_days" min={1} max={1825} defaultValue={180} required /></label>
            <label>Autorização
              <select className={inputCls} name="basis" required>
                {Object.entries(BASIS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label>Como foi registrada<input className={inputCls} name="consent_note" maxLength={500} placeholder="Ex.: avisado no início da chamada" /></label>
            <label className="sm:col-span-2">Transcrição ou ata (deixe vazio para enviar áudio depois)
              <textarea className={inputCls} name="transcript" rows={5} placeholder="[00:01:10] Ana: precisamos de 200 canecas até 10/03" /></label>
            <label className="sm:col-span-2">ou arquivo TXT, VTT ou SRT<input type="file" name="file" accept=".txt,.vtt,.srt,.md" className="block" /></label>
            <label className="flex gap-2 sm:col-span-2"><input type="checkbox" name="notes" />O texto é uma ata ou anotação, não uma transcrição.</label>
            <label className="flex gap-2 sm:col-span-2"><input type="checkbox" name="consent" required />
              Confirmo que esta autorização existe. Nada foi gravado escondido.</label>
            <button className={buttonCls}>Registrar</button>
          </form>
        </Card>
      </div>
      <form className="mb-3 flex gap-2">
        <input className={inputCls} name="q" defaultValue={sp.q} placeholder="Buscar nas transcrições e resumos" aria-label="Buscar nas transcrições e resumos" />
        <button className={ghostCls}>Buscar</button>
      </form>
      {!meetings.data.length ? <Empty>Nenhuma reunião.</Empty> : (
        <Table head={["Reunião", "Data", "Situação"]}>
          {meetings.data.map((m) => (
            <tr key={m.id}><td><Link className="underline" href={`/reunioes/${m.id}`}>{m.title}</Link></td>
              <td>{date(m.held_on && `${m.held_on}T12:00:00Z`, workspace.timezone)}</td>
              <td><Badge tone={m.status === "applied" ? "good" : "warn"}>{STATUS[m.status as keyof typeof STATUS]}</Badge></td></tr>
          ))}
        </Table>
      )}
    </>
  );
}
