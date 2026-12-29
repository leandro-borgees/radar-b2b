import Link from "next/link";
import { Badge, Card, Flash, ghostCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { lastTests, providerViews, STATUS_LABEL, type ProviderStatus } from "@/modules/setup/providers";
import { Back } from "../back";
import { testProvider } from "./actions";

const TONE: Record<ProviderStatus, "good" | "warn" | "bad" | "neutral"> = { configurado: "good", simulado: "warn", falha: "bad", nao_conectado: "neutral" };

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string; falhou?: string }> }) {
  const sp = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const { data, error } = await supabase.from("connections").select("provider,status").eq("workspace_id", workspace.id);
  if (error) throw new Error(error.message);
  const settings = await supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle();
  if (settings.error) throw new Error(settings.error.message);
  const tests = lastTests(settings.data?.channels);
  const providers = providerViews(process.env, data, sp.falhou);
  return (
    <>
      <PageHeader title="Configuração guiada" hint="Variáveis ficam no painel da hospedagem; aqui aparecem só os nomes."><Back /></PageHeader>
      <Flash params={sp} />
      <p className="mb-4 text-sm text-stone-600">&quot;Configurado&quot; quer dizer que os dados existem, não que o fluxo foi homologado.
        O teste desta tela só lê: não envia mensagem, não gera conteúdo e não muda campanha. Fica gravado só o último resultado de cada provedor.</p>
      <ul className="grid gap-3 md:grid-cols-2">
        {providers.map((p) => (
          <li key={p.key}>
            <Card title={p.name}>
              <div className="space-y-2 text-sm">
                <p><Badge tone={TONE[p.status]}>{STATUS_LABEL[p.status]}</Badge></p>
                {tests[p.key] && <p className="text-stone-600">Último teste em {date(tests[p.key]!.at, workspace.timezone)}: {tests[p.key]!.ok ? "passou" : "falhou"}. {tests[p.key]!.message}</p>}
                {!!p.missing.length && <p>Falta: <span className="break-all font-mono text-xs">{p.missing.join(", ")}</span></p>}
                {!!p.pending.length && <ul className="list-disc pl-5 text-stone-600">{p.pending.map((t) => <li key={t}>{t}</li>)}</ul>}
                <div className="flex flex-wrap gap-2">
                  <Link className={ghostCls} href={p.href}>{p.hrefLabel}</Link>
                  {p.testable && role === "owner" && (
                    <form action={testProvider}><input type="hidden" name="provider" value={p.key} />
                      <button className={ghostCls} aria-label={`Testar conexão: ${p.name}`}>Testar conexão</button></form>
                  )}
                </div>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </>
  );
}
