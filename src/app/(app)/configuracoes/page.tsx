import Link from "next/link";
import { Card, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";

export default async function Page() {
  const { role, workspace } = await requireContext(["owner", "commercial_manager"]);
  const items = [
    ["equipe", "Equipe e parceiros", "Convites, acessos e parceiros fabricantes"],
    ["etapas", "Etapas do funil", "Nomes, ordem e tipos"],
    ["operacao", "Operação", "Marca e regras comerciais"],
    ["margem", "Regras de margem", "Piso por segmento, quantidade e campanha, com alçada"],
    ["radar", "Radar e agentes", "Objetivos, perfil ideal, limites e pesos da pontuação"],
    ["provedores", "Configuração guiada", "Situação de cada provedor, o que falta e teste sem envio"],
    ["conexoes", "Conexões", "Situação das integrações (somente leitura)"],
    ["saude", "Saúde do sistema", "Cron, fila em segundo plano e alertas"],
    ["qualidade", "Qualidade dos envios", "Retidos, bloqueios e avisos do fiscal"],
    ...(role === "owner" ? [
      ["privacidade", "Privacidade (LGPD)", "Exportar, corrigir e anonimizar titulares; retenção"],
      ["auditoria", "Auditoria", "Trilha de ações da operação"],
      ["tarefas", "Tarefas em segundo plano", "Falhas e pendências: reprocessar ou cancelar"],
    ] : []),
  ];
  return (
    <>
      <PageHeader title="Equipe e configurações" hint={workspace.name} />
      <div className="grid gap-3 sm:grid-cols-2">
        {items.map(([path, title, hint]) => (
          <Card key={path}><Link className="font-medium underline" href={`/configuracoes/${path}`}>{title}</Link>
            <p className="text-sm text-stone-600">{hint}</p></Card>
        ))}
      </div>
    </>
  );
}
