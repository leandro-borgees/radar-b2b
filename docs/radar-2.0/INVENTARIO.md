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

---

# Inventário depois do Radar 2.0 (branch `radar-2.0`, 25/12/2026)

Comparado com o inventário "antes" (código em `f43b610`). Contagens feitas no repositório nesta data.

## Verificação

| Verificação | Antes (`f43b610`) | Depois (25/12/2026) |
|---|---|---|
| Testes (`npx vitest run`) | 27 arquivos, 263 testes, todos passaram | 44 arquivos, 474 testes passaram, 1 todo (roteiro 15) |
| Lint (`npm run lint`) | sem apontamentos | sem erros |
| Typecheck (`npm run typecheck`) | sem erros | sem erros |
| Build (`npm run build`) | falhava sem variáveis; passava com valores de preenchimento | não reexecutado nesta documentação; informado como passando com variáveis fictícias |

## Tamanho do código

| Item | Antes | Depois |
|---|---|---|
| Migrações em `supabase/migrations` | 10 (`0001` a `0010`) | 19 (`0001` a `0019`) |
| Módulos em `src/modules` | 14 | 28 |
| Páginas (`page.tsx`) em `src/app` | 68 | 101 |
| Rotas de API (`route.ts`) em `src/app` | 21 | 24 |
| Arquivos de actions (`actions.ts`) em `src/app` | 26 | 43 |
| Arquivos `.ts` e `.tsx` em `src` | 257 | 413 |

Desde `f43b610`, nenhum arquivo de `src/app` ou `src/modules` foi removido (`git diff --diff-filter=D`). O aumento vem das fases 1 a 12.

## Migrações (estado no repositório)

| Migração | Conteúdo | Aplicada no Supabase? |
|---|---|---|
| 0001 a 0007 | Núcleo, CRM, vendas, canais, endurecimento, revisão de segurança, arte | Sim, segundo o README (20/12/2026) |
| 0008 a 0010 | Carteira protegida desligada, texto de abordagem, sinais | Não confirmado |
| 0011 a 0015 | Agentes, inteligência, comercial, estúdio e marketing, crescimento | **Sim (25/12/2026)** |
| 0016 a 0019 | Índice de cadência, piso de margem, índices do estúdio, guardas de autoria | **Não** |

## Fases 1 a 12

Estados em `HOMOLOGACAO.md`, seção 2. Resumo: 5 implementadas (fases 1, 3, 4, 5 e 9, esta última com dados da Ageu pendentes) e 7 parciais (fases 2, 6, 7, 8, 10, 11 e 12). **Nenhuma homologada.**

## Riscos corrigidos na auditoria

1. Radar IA: qualquer papel comercial disparava agente de venda pela conversa. Corrigido: só gestão (commit `331a811`).
2. Autoria de aprovação de peça criativa e de verificação de edital podia ser forjada pela API. Corrigido: migração 0019 (commit `331a811`).

## Pontos da auditoria anterior, revalidados

Os pontos do "antes" (`contacts/find.ts`, `contacts/jobs.ts`, `crm/queue.ts`, `crm/approach.ts`, `/sinais`, `/hoje`, `reactivation/jobs.ts`, cancelamento de job) foram tratados pelas fases 2 a 5 e 11. `reactivation/jobs.ts` continua sem jobs (ver `HOMOLOGACAO.md`, seção 6).

## Limitações registradas

Lista completa em `HOMOLOGACAO.md`, seção 6. Destaques: nenhuma fonte real coletada; sem adaptador de API de anúncios; vídeo não conectado; carteira e relatórios em memória; `docs/operacao.md` e `docs/anuncios.md` desatualizados.
