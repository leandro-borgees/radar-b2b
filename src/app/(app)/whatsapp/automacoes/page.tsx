import Link from "next/link";
import { Badge, Card, Empty, Field, Flash, PageHeader, Pagination, Table, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { must } from "@/modules/whatsapp/context";
import { saveAutomation, setSequence } from "../actions";

const KINDS = {
  briefing_ack: "Confirmação de briefing", missing_info: "Informação faltante",
  proposal_followup: "Acompanhamento de proposta", reactivation: "Reativação",
};
const STATUS: Record<string, string> = { active: "Ativa", paused: "Pausada", stopped: "Interrompida", done: "Concluída" };
const SIZE = 20;

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; status?: string; q?: string; p?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const ws = workspace.id;
  const manager = role === "owner" || role === "commercial_manager";
  const autos = must(await supabase.from("automations").select("id, kind, template_id, delay_hours, max_steps, send_from_hour, send_to_hour, enabled").eq("workspace_id", ws)) ?? [];
  const templates = must(await supabase.from("message_templates").select("id, name").eq("workspace_id", ws).not("internal_approved_at", "is", null).order("name")) ?? [];

  const page = Math.max(1, Number(sp.p) || 1);
  let query = supabase.from("sequences").select("id, automation_id, contact_id, step, status, stop_reason, next_at")
    .eq("workspace_id", ws).order("next_at", { ascending: true, nullsFirst: false }).range((page - 1) * SIZE, page * SIZE);
  if (sp.status && sp.status in STATUS) query = query.eq("status", sp.status);
  const q = (sp.q ?? "").trim().replace(/[%_\\]/g, "");
  if (q) {
    const found = must(await supabase.from("contacts").select("id").eq("workspace_id", ws).ilike("name", `%${q}%`).limit(100)) ?? [];
    query = query.in("contact_id", found.map((c) => c.id));
  }
  const rows = must(await query) ?? [];
  const contacts = rows.length
    ? must(await supabase.from("contacts").select("id, name").eq("workspace_id", ws).in("id", rows.map((r) => r.contact_id))) ?? [] : [];
  const base = "/whatsapp/automacoes?" + new URLSearchParams({ q: sp.q ?? "", status: sp.status ?? "" }).toString();

  return (
    <>
      <PageHeader title="Automações" hint="Param quando o contato responde, a oportunidade fecha ou ele se descadastra">
        <Link className={ghostCls} href="/whatsapp">Voltar</Link>
      </PageHeader>
      <Flash params={sp} />
      <div className="grid gap-4 md:grid-cols-2">
        {Object.entries(KINDS).map(([kind, label]) => {
          const a = autos.find((x) => x.kind === kind);
          return (
            <Card key={kind} title={label}>
              <p className="mb-2"><Badge tone={a?.enabled ? "good" : "warn"}>{a?.enabled ? "Ligada" : "Desligada"}</Badge></p>
              {manager && (
                <form action={saveAutomation} className="space-y-2">
                  <input type="hidden" name="kind" value={kind} />
                  <Field label="Modelo aprovado (preenche o primeiro nome automaticamente)">
                    <select name="templateId" defaultValue={a?.template_id ?? ""} className={inputCls}>
                      <option value="">Nenhum</option>
                      {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </Field>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Espera (horas)"><input type="number" name="delay" min={0} max={720} defaultValue={a?.delay_hours ?? 24} className={inputCls} /></Field>
                    <Field label="Máximo de passos"><input type="number" name="steps" min={1} max={3} defaultValue={a?.max_steps ?? 2} className={inputCls} /></Field>
                    <Field label="Das (hora)"><input type="number" name="from" min={0} max={23} defaultValue={a?.send_from_hour ?? 9} className={inputCls} /></Field>
                    <Field label="Até (hora)"><input type="number" name="to" min={1} max={24} defaultValue={a?.send_to_hour ?? 18} className={inputCls} /></Field>
                  </div>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={a?.enabled} /> Ligada</label>
                  <button className={buttonCls}>Salvar</button>
                </form>
              )}
            </Card>
          );
        })}
      </div>
      <h2 className="mb-2 mt-6 font-medium">Sequências</h2>
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <Field label="Contato"><input name="q" defaultValue={sp.q} className={inputCls} /></Field>
        <Field label="Situação">
          <select name="status" defaultValue={sp.status ?? ""} className={inputCls}>
            <option value="">Todas</option>
            {Object.entries(STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <button className={buttonCls}>Filtrar</button>
      </form>
      {rows.length === 0 ? <Empty>Nenhuma sequência.</Empty> : (
        <Table head={["Contato", "Automação", "Passos enviados", "Situação", "Próximo", ""]}>
          {rows.slice(0, SIZE).map((s) => (
            <tr key={s.id}>
              <td>{contacts.find((c) => c.id === s.contact_id)?.name ?? "—"}</td>
              <td>{KINDS[autos.find((a) => a.id === s.automation_id)?.kind as keyof typeof KINDS] ?? "—"}</td>
              <td>{s.step}</td>
              <td>{STATUS[s.status]}{s.stop_reason && <p className="text-xs">{s.stop_reason}</p>}</td>
              <td>{date(s.next_at, workspace.timezone)}</td>
              <td>
                {(s.status === "active" || s.status === "paused") && (
                  <form action={setSequence} className="flex gap-2">
                    <input type="hidden" name="id" value={s.id} />
                    <button className={ghostCls} name="action" value={s.status === "active" ? "pause" : "resume"}>{s.status === "active" ? "Pausar" : "Retomar"}</button>
                    <button className={ghostCls} name="action" value="stop">Encerrar</button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={rows.length > SIZE} base={base} />
    </>
  );
}
