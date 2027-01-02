# Arquitetura da força de trabalho de IA

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

Reaproveita o que existia: não há segundo runtime, fila, CRM ou motor de preço.

| Camada | Fonte canônica | Observação |
|---|---|---|
| Agentes e tarefas (DAG) | `src/modules/agents` (`runtime`, `cycle`, `approvals`) | `claim_agent_task` atômico |
| Fila e agendamento | tabela `jobs`, `claim_jobs`, `src/worker/tick.ts` | cron `/api/cron` (`vercel.json`) ou `npm run worker` |
| Concorrência | `src/worker/pool.ts` | `WORKER_CONCURRENCY` 3 (1–8); 25 jobs por ciclo; `agent.run` em paralelo; demais jobs em série por workspace+canal ou tipo; vale **por processo** |
| Diretor | `modules/director` | plano; delegação por `delegation.ts` (AUTO LIMITADO: até 5/dia) |
| Skills | `modules/skills` | versão, publicação, suspensão, execução registrada |
| Processos | `modules/processes` | etapas, execuções, retorno (`returns.ts`); situação deriva das etapas |
| Gates de efeito | `maintenance/pause`, `maintenance/emergency`, `*/gate`, flags | emergência fecha na dúvida |
| Fiscal | `modules/quality` | regras, IA só acrescenta avisos, revisão de mídia, pós-execução |
| Memória | `modules/companies` | por finalidade; papel aplicado por RLS |
| Funil | `reports/events` (versão 2) | derivado do CRM, sem regravar |

Fluxo de um efeito externo: rascunho → aprovação presa ao conteúdo (hash) → job → revalidação (flag, emergência, aprovação, versão) → provedor → confirmação; resultado incerto não é reenviado sozinho.

Catálogo e controles: [SKILLS_PROCESSOS](SKILLS_PROCESSOS.md). Base: [ARQUITETURA 2.0](../radar-2.0/ARQUITETURA.md), [AGENTES 2.0](../radar-2.0/AGENTES.md).
