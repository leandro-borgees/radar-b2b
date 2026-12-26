# Agentes

Estado em 25/12/2026. Este documento separa duas coisas que têm o mesmo nome:

1. **Agentes de desenvolvimento**: subagentes usados para escrever este código. Não rodam no produto.
2. **Agentes de produção**: os 13 agentes de IA implementados dentro do Radar (`src/modules/agents/registry.ts`). São o objeto deste documento.

## 1. Modelos de desenvolvimento

O dono proibiu o uso de Opus, também no produto (`CONTRATOS.md`, `ROADMAP.md`). O teto é Claude Sonnet 5.6. Na divisão de trabalho deste ciclo:

- Direção, frentes de código e auditoria: Sonnet 5.6, no lugar do Opus previsto no prompt master.
- Documentação e conferências repetitivas: Haiku 5.5.

Nenhum modelo acima do Sonnet é chamado por este repositório (ver seção 4).

## 2. Os 13 agentes de produção

Registro em `src/modules/agents/registry.ts`. Cada agente tem objetivo, nível de modelo padrão e lista de ferramentas com efeito declarado (`read`, `draft`, `write`, `external`). Os executores estão em `handlers` de cada módulo e são reunidos em `src/modules/agents/handlers.ts`.

| Chave | Nome | Nível | Executor (`kind`) | Pode rodar sem entrada | Estado |
|---|---|---|---|---|---|
| `director` | Diretor estratégico | advanced | `director.plan` | sim | implementado: plano do dia com regras; a IA só redige a síntese |
| `market` | Inteligência de mercado | standard | `market.sweep` | sim | implementado; depende de fontes permitidas e ligadas |
| `research` | Pesquisa empresarial | standard | `research.icp` | sim | implementado; nasce desligado |
| `enrichment` | Enriquecimento | economy | `enrichment.company` | não (uma empresa por tarefa, pedida) | implementado |
| `prospecting` | Prospecção | standard | `prospecting.draft` | sim | implementado; rascunhos, sem envio |
| `attendance` | Atendimento comercial | standard | `attendance.qualify` | não (uma tarefa por lead inbound) | implementado; não envia mensagem nem cria cotação |
| `traffic` | Gestor de tráfego | standard | `analyze` | sim | implementado só para análise e recomendação |
| `creative` | Estúdio criativo | standard | `creative.draft` | sim | implementado; só cria rascunho para briefing sem peça |
| `partners` | Parcerias | economy | `partners.discover` | sim | implementado; registra prospectos |
| `retention` | Retenção | economy | `retention.scan` | sim | implementado; sugere ações |
| `tenders` | Compras públicas | standard | `tenders.scan` | sim | implementado; depende do PNCP |
| `analyst` | Analista de resultados | advanced | `analyst.report` | sim | implementado; sugestões com amostra explícita |
| `quality` | Qualidade | economy | `quality.check` | sim | implementado: confere sinais e oportunidades por regras |

Observações conferidas no código:

- O agente `traffic` tem a ferramenta externa `ads.change` declarada no registro, mas nenhum executor a chama. A alteração de campanha acontece por tela, em `src/app/(app)/anuncios/autorizacoes`, com autorização e aprovação (seção 6). Sem adaptador de API, nada é enviado à plataforma.
- O agente `creative` tem a ferramenta externa `media.generate`, mas nenhum executor de agente a chama. A imagem paga é gerada por ação de tela (`src/modules/studio/image.ts`), com aprovação.
- O plano do diretor (`planFacts` em `src/modules/agents/core.ts`) conta sinais novos, retornos atrasados, tarefas vencidas, oportunidades classe A, contatos recebidos sem resposta, aprovações pendentes, falhas de agente, tarefas aguardando revisão e fontes com erro. Ele não lê anúncios, orçamento nem riscos de mídia, embora o prompt master peça esses itens.

## 3. Ciclo de uma tarefa

Tabelas: `agent_tasks` (a tarefa), `agent_runs` (cada execução), `tool_calls` (cada ferramenta usada), `agent_memory` (memória por agente e chave) e `approvals`.

Estados de `agent_tasks`: `queued`, `running`, `waiting_approval`, `waiting_human`, `done`, `failed`, `cancelled` e `rejected`. Estados "abertos" para cancelamento: `queued`, `running`, `waiting_approval` e `waiting_human`.

Fluxo (`src/modules/agents/runtime.ts`):

1. Uma tarefa é criada por `createTask` (tela, Radar IA, agenda ou outro agente) e recebe um despertar na fila (`agent.run`). A chave de deduplicação evita tarefa repetida.
2. `claim_agent_task` (RPC em `0011_agents.sql`) decide se pode rodar. Resultados possíveis: `ok`, `paused`, `disabled`, `waiting_dependency`, `busy`, `daily_limit`, `not_queued` e `missing`.
3. Se alguma dependência falhou, cancelou ou foi recusada, a tarefa vira `failed` com "Uma tarefa anterior falhou".
4. O executor roda. Cada ferramenta passa por `ctx.tool`, que checa cancelamento, pausa, prazo e permissão, e grava uma linha em `tool_calls`.
5. Ao terminar, o status só é gravado se a tarefa ainda estiver `running`. Um cancelamento não é sobrescrito.
6. Resultado com `needsApproval` vai para `waiting_approval`. Com `needsHuman`, vai para `waiting_human` e o resumo recebe "Precisa de você".

Limites padrão, por agente (colunas de `agent_configs`):

| Limite | Padrão | Faixa aceita |
|---|---|---|
| Tempo por execução (`timeout_seconds`) | 120 s | 10 a 240 s |
| Tokens por execução (`max_tokens_per_run`) | 30.000 | até 500.000 |
| Execuções por dia (`max_runs_per_day`) | 20 | até 500 |
| Execuções simultâneas (`max_concurrency`) | 1 | 1 a 5 |

Execução presa em `running` há mais de 10 minutos vira `failed` com "reprocesse" (`scheduleAgents`). Não há repetição automática dessa falha: quem reprocessa é a pessoa, pela tela.

Encadeamento: um agente pode criar tarefa para outro (`handoff`). A cadeia tem no máximo três níveis (a tarefa original e dois filhos).

Reprovação (`rejectTask`) marca o resultado como `rejected` com nota, mas não desfaz registros que o agente já gravou. Reexecução (`retryTask`) exige que a tarefa esteja em `failed`, `cancelled`, `rejected`, `waiting_human` ou `waiting_approval`.

## 4. Modelos e custo

Roteamento em `src/modules/ai/provider.ts`:

| Nível | Modelo com Claude | Observação |
|---|---|---|
| `economy` | `claude-haiku-5-5` | `ANTHROPIC_MODEL_ECONOMY` substitui, se não for Opus |
| `standard` | `claude-sonnet-5-6` | `ANTHROPIC_MODEL_STANDARD` substitui, se não for Opus |
| `advanced` | `claude-sonnet-5-6` | `ANTHROPIC_MODEL` substitui, se não for Opus |

Qualquer valor de variável que contenha `opus`, `fable` ou `mythos` é ignorado e volta ao padrão. Não há chamada de servidor que troque de modelo (sem fallback): erro ou recusa do modelo cai nas regras simples.

Provedor: Claude se houver `ANTHROPIC_API_KEY`; senão OpenAI se houver `OPENAI_API_KEY` **e** `OPENAI_MODEL`; `AI_PROVIDER` força um dos dois, e se o forçado não estiver configurado, a resposta sai por regras (nunca troca de provedor). Com OpenAI, o nível `economy` usa `OPENAI_MODEL_ECONOMY` quando definido; senão usa `OPENAI_MODEL`.

Orçamento (`reserve_ai_tokens`, mês civil em `America/Sao_Paulo`):

- Antes de cada chamada, reserva uma estimativa (tamanho da entrada em caracteres dividido por 3, mais a saída máxima: 8.000 tokens no Claude, 2.000 na OpenAI). Se a soma passar do limite, a chamada não acontece.
- Depois, o consumo real substitui a reserva em `ai_usage`, com provedor, modelo e custo estimado.
- O limite mensal vem de `OPENAI_MONTHLY_TOKEN_LIMIT` (padrão 200.000, aplicado a Claude e OpenAI). Cada operação pode definir `radar_settings.ai_monthly_token_limit`, mas só para baixo.
- O custo usa uma tabela de preços dentro do código (`PRICES`), registrada como conferida em 25/12/2026. Confira na documentação do provedor antes de usar o número em cobrança.

Sem chave, sem orçamento ou com erro, o resultado vem de regras simples (`fallback` em `src/modules/ai/tasks.ts`) e a tela deve dizer que foi regra, não IA. Quem chama `ctx.ai` deve tratar `error` como ausência de resultado.

## 5. Dados externos e saída da IA

- Todo texto vindo de fora (site, fonte, formulário, mensagem) entra na IA dentro de `<dados_externos>` (`asData` em `src/modules/ai/mask.ts`), com instrução de que é só dado.
- A saída é pedida em JSON com esquema e validada com Zod. Saída fora do esquema é descartada.
- Em `products`, só são aceitos IDs que existem no catálogo.
- A IA nunca aprova preço, prazo, arte, anúncio ou disparo de mensagem; só sugere para revisão humana (`SYSTEM` em `tasks.ts`).

Mais detalhes em `SEGURANCA.md`.

## 6. Autonomia, permissões e aprovações

Autonomia por agente (`agent_configs.autonomy`, padrão `suggest`):

| Autonomia | Efeito |
|---|---|
| `suggest` | Lê e cria rascunhos e sugestões. Não altera registros. |
| `draft` | Igual a `suggest` para escrita (`write` continua recusado). |
| `execute` | Permite ferramentas `write`. Ferramentas `external` exigem `execute` e aprovação consumida. |

Regras em `denial` (`registry.ts`): ferramenta fora da lista do agente é recusada; ferramenta desativada pelo operador (`disabled_tools`) é recusada; `write` exige `execute` ou pedido direto do operador (`created_by` preenchido); `external` exige `execute`.

Agentes nascem desligados (`enabled = false`) e em `suggest`. Só quem é `owner` escreve em `agent_configs`; a gestão comercial lê e altera a `radar_settings` (RLS da 0011). Pedido direto do operador roda mesmo com o agente desligado, mas nunca passa pela pausa geral.

Aprovações (`src/modules/agents/approvals.ts`):

- Cada aprovação guarda ação, assunto, conteúdo, valor e prazo. O conteúdo vira um hash SHA-256 de JSON com chaves ordenadas (`stable`).
- `requestApproval` revoga as aprovações anteriores do mesmo assunto e cria uma nova, que expira em 48 horas por padrão.
- `consumeApproval`, chamada imediatamente antes do efeito externo, confere o hash, o valor e o prazo no banco (`consume_approval`). Serve uma vez só. Se o conteúdo mudou, a aprovação não vale.
- A decisão da pessoa passa por `decide_approval` (RPC), que confere o hash.

Efeitos externos com aprovação hoje:

- Mudança de verba ou pausa de campanha publicada (`ads.change`): autorização em `ad_authorizations` (campanha, ações, verba máxima, limite de mudanças por dia, validade), aprovação consumida e, para publicar, `ALLOW_LIVE_ADS=true`. Sem adaptador, o resultado é `NO_ADAPTER`.
- Imagem paga (`media.generate`): só com `ALLOW_LIVE_MEDIA=true`, `OPENAI_IMAGE_MODEL`, `OPENAI_API_KEY`, aprovação consumida, limite diário de `STUDIO_IMAGE_DAILY_LIMIT` e o worker.

## 7. Pausa, cancelamento e interrupção

- **Pausa geral** (`radar_settings.automations_paused`, botão em `/comando`): o `claim_agent_task` devolve `paused` e o agendador não cria tarefas. Tarefas já em execução param no próximo passo (`alive()`).
- **Trabalhos automáticos**: A pausa geral também adia os trabalhos automáticos: sequências de WhatsApp, conversões, importação de anúncios, PNCP diário, radar de eventos, coleta de sinais, pontuação e limpeza de arquivos (`src/modules/maintenance/pause.ts`, aplicado no `tick.ts`). Ações manuais (mensagem agendada por uma pessoa, coleta ou varredura pedida na tela, reprocessamento) continuam.
- **Cancelamento** (`cancelTask`): só muda estados abertos. A execução para no próximo passo com "Tarefa cancelada".
- **Prazo**: a execução passa do prazo (`timeout_seconds`) e para com "Tempo limite da tarefa esgotado".

## 8. Radar IA

Conversa em `/assistente`, com `assistant_messages`. Responde com fatos da operação lidos por consultas determinísticas (`src/modules/assistant/facts.ts`), usando o cliente do próprio usuário (RLS vale). Propostas possíveis (`src/modules/assistant/rules.ts`): `create_task`, `register_company` e `run_agent`.

Nenhuma proposta roda antes da confirmação da pessoa. Só `owner` e `commercial_manager` podem confirmar `run_agent` (correção da auditoria de 25/12/2026, commit `331a811`). Antes disso, qualquer papel comercial disparava um agente pela conversa.

## 9. Telas

- `/agentes`: lista dos agentes, estado, tarefas e falhas. `/agentes/[id]`: execuções, evidências e ferramentas usadas.
- `/comando`: "Precisa de você", "Maior impacto" (plano do dia, visível à gestão), "O que a IA executou", "Falhas e alertas", "Consumo de IA no mês" (só proprietário) e "Controle das automações" (pausa geral).
- `/comando/aprovacoes`: aprovações pendentes, com decisão.
- `/configuracoes/radar`: objetivos, ICP, zonas, metas e orçamento.
- `/assistente`: Radar IA.

Nenhuma dessas telas foi aberta em navegador nesta documentação (ver `HOMOLOGACAO.md`).

## 10. Testes

- `tests/agents.test.ts` (9 casos): runtime, autonomia e aprovações.
- `tests/assistant.test.ts` (9 casos): interpretação de pedidos e confirmação de propostas.
- `tests/ai.test.ts` (12 casos): mascaramento e cliente de IA.
- `tests/e2e/roteiros.test.ts`, roteiros 12 e 14: IA sem chave, limite mensal, configuração, pausa e cancelamento.
- `tests/guards.test.ts`: autoria protegida no banco (0019).

Não há teste de execução real de nenhum agente contra o modelo da Anthropic ou da OpenAI. Toda chamada de IA dos testes é simulada.
