# Inventário antes do Radar 2.0 (código em `f43b610`, 25/12/2026)

## Baseline

| Verificação | Resultado |
|---|---|
| `npm test` | 27 arquivos, 263 testes, todos passaram |
| `npm run lint` | sem apontamentos |
| `npm run typecheck` | sem erros |
| `npm run build` | falha sem variáveis de ambiente (`/api/cron` exige `NEXT_PUBLIC_SUPABASE_URL`); passa com valores de preenchimento |

## Pontos da auditoria anterior, revalidados no código

| Ponto | Situação encontrada |
|---|---|
| `contacts/find.ts` pega o primeiro telefone/e-mail | Confirmado |
| `contacts/jobs.ts` ignora empresa com qualquer contato | Confirmado |
| `crm/queue.ts` sem score comercial | Confirmado |
| `crm/approach.ts` presume feira | Confirmado (`"feira do setor"`) |
| `/sinais` ordena por criação | Confirmado |
| `/hoje` exige evento (`events!inner`) | Confirmado |
| `reactivation/jobs.ts` vazio | Confirmado |
| Cancelar job em execução era sobrescrito pelo worker | Encontrado e corrigido em `worker/tick.ts` |

## Prontos antes desta rodada

CRM com funil e tarefas, radar de eventos com coleta permitida, sinais, leitura e busca com IA, PNCP (coleta), leads de anúncios, WhatsApp oficial (não verificado ao vivo), catálogo, site, cotação, proposta, arte, produção, financeiro, anúncios, relatórios, recuperação de senha. Detalhe em `docs/matriz-requisitos.md`.

## Conflito conhecido

O prompt 2.0 pede preservar contas protegidas; o dono pediu antes para desligar o bloqueio (migração 0008). Mantido desligado, com os dados e as chamadas preservados.
