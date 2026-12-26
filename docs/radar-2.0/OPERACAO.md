# Operação, publicação e rollback

> **Atualização 26/12/2026:** documento histórico, com trechos superados. Migrações até a 0021 já aplicadas; agora existem `/api/health`, `/configuracoes/saude` e alertas internos.

Estado em 25/12/2026. **As migrações 0011 a 0019 foram aplicadas no Supabase de produção. O Radar 2.0 foi publicado no `main` em 26/12/2026 e está no ar; segue sem homologação com os serviços reais.** O esquema real foi comparado com um banco local montado pelos mesmos arquivos: colunas, restrições, índices, políticas e gatilhos iguais; só a função `private.bind_art_version` (0007) difere num comentário. A `0020_tighten_permissions` foi aplicada em 26/12/2026. Não reaplique as migrações 0011 a 0019; os passos de aplicação abaixo ficam como registro.

Documentos relacionados: `docs/operacao.md` (operação do dia a dia, anterior ao 2.0), `docs/publicacao-vercel.md` e `docs/publicacao-vps.md` (passos de hospedagem), `SEGURANCA.md` (travas e riscos).

## 1. Regras que valem sempre

- **Push em `main` publica em produção.** A branch de trabalho é `radar-2.0`. Não fazer merge nem push para `main` sem autorização explícita, por passo.
- **Dados de produção são reais.** Nunca tratar a operação Ageu Brindes (`slug geobrindes`) como ambiente de teste. Nenhum script de teste deve apontar para ela.
- **Travas `ALLOW_LIVE_*` ficam `false`** até a homologação de cada canal. Ativar uma trava é ato separado, com autorização.
- **Agentes nascem desligados.** Não ligar agente, agenda ou coleta antes de configurar a operação (seção 6).

## 2. Componentes em produção

| Componente | Função | Onde |
|---|---|---|
| Aplicação Next.js | Telas, actions, APIs, webhooks, páginas públicas | Vercel (`vercel.json`) ou contêiner `app` (VPS) |
| Cron | Executa `tick` a cada minuto (`/api/cron`) | Vercel; exige plano Pro para intervalo de um minuto |
| Worker | Executa `tick` em laço de 30 s (`npm run worker`) | Contêiner `worker` na VPS; na Vercel não é necessário |
| Supabase | Postgres, Auth, Storage | Projeto próprio, já existente |
| Caddy | HTTPS na VPS | `deploy/Caddyfile` |

Não se deve rodar o worker e o cron ao mesmo tempo para a mesma operação sem necessidade: a fila é segura contra execução dupla (`claim_jobs` com `FOR UPDATE SKIP LOCKED`), mas o gasto e as chamadas externas dobram.

### 2.1 Ponto de atenção na VPS

`npm run worker` executa `tsx --env-file=.env.local src/worker/index.ts`. O `.dockerignore` exclui `.env*`, então o arquivo `.env.local` não entra na imagem. O compose injeta as variáveis de `deploy/.env` com `env_file`, mas o flag `--env-file` aponta para um arquivo que pode não existir dentro do contêiner. **Não verificado nesta documentação** se o `tsx` e o Node 24 usados tolerarem isso. Antes de publicar pela VPS, subir o contêiner worker em teste e conferir `docker compose logs worker`. Se houver erro de arquivo ausente, a correção é no código ou no comando do compose, com autorização.

## 3. Estado da fila e do agendador (conferido no código)

- `tick` (`src/worker/tick.ts`): primeiro roda o `schedule` de cada módulo; depois reivindica jobs um a um com `claim_jobs(1)`, até 25 por ciclo, respeitando o orçamento de tempo (240 s no cron).
- Falha: `attempts` alcança `max_attempts` (padrão 5) → `failed`; senão volta a `pending` com espera de `30 · 2^(tentativa-1)` s, até 3600 s.
- Job `running` há mais de 10 minutos é reivindicado de novo, ou vira `failed` se já esgotou as tentativas (`0006_security_review.sql`).
- O `docs/operacao.md` anterior diz que o ciclo reivindica 10 jobs de uma vez. Está desatualizado: o código atual reivindica um por vez, até 25 por ciclo.
- `reactivation` não registra jobs (`src/modules/reactivation/jobs.ts`).

Tipos de job registrados em `src/worker/tick.ts` (lista completa em `docs/operacao.md`, tabela de jobs): `radar.collect`, `whatsapp_sequence_step`, `whatsapp_scheduled_send`, `ads.conversion`, `ads.import`, `signals.pncp`, `agent.run`, `cadence.advance`, além dos de `intel`, `attendance`, `marketing`, `studio`, `partnerships`, `tenders`, `retention`, `learning`, `scoring`, `contacts` e `maintenance`.

## 4. Ordem de publicação

Pré-requisitos (todos antes de qualquer alteração em produção):

1. **Autorização explícita** para cada passo marcado abaixo como "autorização".
2. **Testes locais verdes** no commit que vai ao ar: `npm test`, `npm run lint`, `npm run typecheck`, `npm run build` (este último com variáveis de ambiente, mesmo fictícias). Em 25/12/2026, os três primeiros passaram; o build não foi reexecutado nesta documentação.
3. **Backup verificável** do projeto Supabase, feito antes da migração 0011. Pode ser o backup do próprio Supabase (conforme o plano) ou um dump. Registrar a data e testar a restauração em um projeto separado de teste. Autorização.
4. **Estado atual das migrações** conferido no projeto. O README diz que 0001 a 0007 estão aplicadas (20/12/2026). O estado de 0008 a 0010 não está confirmado no repositório. Antes de aplicar qualquer coisa, listar as migrações já registradas no projeto.

Passos:

5. **Checar duplicidade antes da 0016.** A migração 0016 cria um índice único de cadência aberta por oportunidade. Se houver duplicidade, o `CREATE UNIQUE INDEX` falha. Verificar antes, depois de aplicar a 0013 (que cria a tabela):

   ```sql
   select workspace_id, opportunity_id, count(*)
   from public.cadence_enrollments
   where status in ('active', 'paused')
   group by workspace_id, opportunity_id
   having count(*) > 1;
   ```

   Se a consulta devolver linhas, resolver os casos (encerrar as inscrições extras) com a pessoa responsável, antes da 0016. Autorização para alterar dados.

6. **Aplicar as migrações em ordem, uma por vez**, de `0011` a `0019`. Verificar cada uma antes de seguir. A ordem é obrigatória: a 0013 depende da 0011 e da 0012, a 0016 depende da 0013, e a 0019 depende das 0014 e 0015 (ela cria gatilhos em `creative_assets` e `public_tenders`). Autorização.

7. **Verificar o esquema** depois de `0019`:

   ```sql
   select to_regclass('public.radar_settings') is not null as radar_settings,
          to_regclass('public.agent_tasks') is not null as agent_tasks,
          to_regclass('public.approvals') is not null as approvals,
          to_regclass('public.touchpoints') is not null as touchpoints,
          to_regclass('public.cadence_enrollments') is not null as cadence_enrollments,
          to_regclass('public.public_tenders') is not null as public_tenders;

   select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and proname in ('claim_agent_task', 'reserve_ai_tokens', 'consume_approval', 'decide_approval');
   ```

   Esperado: todos verdadeiros e as quatro funções listadas. Esta consulta só lê o esquema.

8. **Variáveis de ambiente** na Vercel ou em `deploy/.env`:
   - Manter `APP_ENCRYPTION_KEY` **igual** ao que já está em uso (senão os tokens gravados não abrem).
   - Gerar `CRON_SECRET` novo, com 16 caracteres ou mais. Sem ele, o cron recusa tudo.
   - `NEXT_PUBLIC_APP_URL` com o domínio de produção.
   - Manter `ALLOW_LIVE_SEND`, `ALLOW_LIVE_ADS`, `ALLOW_LIVE_CONVERSIONS` e `ALLOW_LIVE_MEDIA` em `false`.
   - Chaves de IA só se a operação for usar IA; sem elas, o sistema usa regras e diz isso na tela.

   Autorização (uso de segredos e de custo).

9. **Publicar o código**: merge de `radar-2.0` em `main` (ou deploy do branch, conforme a configuração da Vercel). Autorização. Em produção, o push em `main` já publica.

10. **Verificações pós-deploy** (sem efeito externo):
    - Login com um usuário de teste da própria operação; abrir `/inicio`, `/comando`, `/agentes`, `/configuracoes/radar`.
    - `GET /api/cron` sem cabeçalho deve responder 401. Com o cabeçalho certo, 200.
    - `GET /api/webhooks/whatsapp` com token errado deve responder 403.
    - Página pública da operação carrega.
    - Logs da Vercel ou do contêiner sem erro repetido.
    - Nenhum agente ligado e `automations_paused` conferido.

11. **Operação inicial** (seção 6), depois de configurada.

Os scripts `scripts/e2e*.ts` não têm atalho em `package.json`; são rodados com `tsx --env-file=.env.local scripts/e2e.ts`. **Eles gravam no Supabase apontado por `.env.local`**: criam operações descartáveis, cujo lote é identificado por `runId`. A limpeza é feita pelo próprio script com `--cleanup <runId>` (cabeçalho de `scripts/e2e.ts`). Só rodar contra um projeto de teste, nunca contra o de produção. `scripts/e2e-guard.ts` impede escrita que cite o workspace `geobrindes`, mas isso não substitui a escolha do projeto. Nenhum desses scripts foi executado nesta documentação.

## 5. Rollback

Não existe migração de desfazer no repositório. O cabeçalho de `0011_agents.sql` aponta para este documento, e esta seção é a referência.

### 5.1 Antes de qualquer reversão, use as travas (sem apagar nada)

| Ação | Efeito | Como |
|---|---|---|
| Parar agentes | Nenhuma tarefa de agente roda, inclusive as agendadas | `radar_settings.automations_paused = true` (botão em `/comando`) |
| Parar envio pelo WhatsApp | Mensagens ficam simuladas | `ALLOW_LIVE_SEND=false` e redeploy |
| Parar anúncios | Nada é criado nem alterado na plataforma | `ALLOW_LIVE_ADS=false` e `ALLOW_LIVE_CONVERSIONS=false` |
| Parar imagem paga | Estúdio deixa de gerar imagem | `ALLOW_LIVE_MEDIA=false` |
| Parar IA | Telas usam regras simples | Remover ou esvaziar `ANTHROPIC_API_KEY` e a dupla OpenAI |
| Parar o cron | `/api/cron` recusa tudo | Remover `CRON_SECRET` na Vercel e redeploy |

A pausa geral também adia os trabalhos automáticos: sequências de WhatsApp, conversões, importação de anúncios, PNCP diário, radar de eventos, coleta de sinais, pontuação e limpeza de arquivos (`src/modules/maintenance/pause.ts`, aplicado no `tick.ts`). Ações manuais (mensagem agendada por uma pessoa, coleta ou varredura pedida na tela, reprocessamento) continuam. Ver `AGENTES.md`, seção 7.

### 5.2 Reverter o código

Preferir voltar ao deploy anterior na Vercel, ou ao commit anterior no `main`. Autorização.

Pela natureza aditiva das migrações (seção 5.3), o código anterior deveria continuar funcionando com o esquema novo. **Não testado contra o Supabase real.** Se o código voltar a uma versão sem as tabelas novas, qualquer tela do Radar 2.0 deixa de funcionar, mas as tabelas e os dados permanecem.

### 5.3 Reverter o banco

Não há script de reversão. Por migração, o que seria desfeito:

| Migração | O que adiciona | Reversão e risco |
|---|---|---|
| 0019 | Funções e gatilhos de autoria em `creative_assets` e `public_tenders` | Remover gatilhos e funções. Sem perda de dados. |
| 0018 | Índices do estúdio | Remover índices. Sem perda de dados. |
| 0017 | Colunas `min_margin_bps`, `needed_by`, `lead_days` em `quote_version_costs` | Remover colunas. Perde os valores gravados. |
| 0016 | Índice único de cadência aberta | Remover índice. Sem perda. |
| 0015 | Dez tabelas: catálogo comercial, kits, parceiros, licitações, retenção, experimentos, relatórios | Remover tabelas. Perde dados dessas áreas. |
| 0014 | Canais, atribuição (`touchpoints`), mídia, estúdio; coluna `intent` em `landing_pages` | Remover tabelas e coluna. Perde a atribuição de leads gravada. |
| 0013 | Colunas de score em `opportunities`; `tasks.kind`; cadências e inscrições | Remover. Perde inscrições e score. |
| 0012 | Colunas em `signals`, `companies`, `contacts`; tabelas de fontes, calendário, concorrência, evidências, supressões; valores aceitos em `signals.kind` e `signals.status` | Restaurar os valores antigos só se nenhum registro usar os novos. Remover tabelas e colunas perde dados. Supressões perdidas significa risco de contato a quem pediu para sair. |
| 0011 | Configuração de radar, agentes, tarefas, execuções, aprovações, memória, conversas do Radar IA; funções de fila de agentes e orçamento de IA; colunas de custo em `ai_usage` | Remover. Perde o histórico de aprovações e de execuções, e o registro de custo de IA. |

Regras:

- **Qualquer remoção de tabela, coluna ou dado é destrutiva.** Exige autorização, backup prévio verificado e SQL escrito e revisado para o caso. Nenhum SQL de reversão está pronto no repositório.
- Se for preciso voltar ao estado anterior sem perder dados, a alternativa é restaurar o backup em projeto separado, comparar e decidir.
- Em regra, preferir **avançar** (corrigir com nova migração aditiva) a remover.

### 5.4 Rollback de dados por engano

Registros de agente e de aprovação têm trilha em `agent_runs`, `tool_calls` e `approvals`. Tarefas podem ser rejeitadas (`rejected`) sem apagar o que já foi gravado. Registros criados por agente que estejam errados devem ser corrigidos pela tela, com a pessoa responsável.

## 6. Configuração inicial da operação

1. Com `.env.local` preenchido, criar a operação e o convite do proprietário:

   ```bash
   npm run bootstrap -- --owner <email>
   ```

   O script cria a organização e o workspace de slug `geobrindes` se não existirem, as etapas padrão do funil e o parceiro "Print Show". Com `--owner`, gera um link de convite válido por 7 dias. **Cada execução com `--owner` cria um convite novo.** Autorização para rodar em produção.

2. Configurar a operação conforme o guia em `HOMOLOGACAO.md`, seção 4. Nada de preço, custo, prazo ou política deve ser inventado para preencher o sistema.
3. Manter agentes desligados até a configuração estar pronta. Depois, ligar um agente por vez, em autonomia `suggest`.
4. Só depois de revisar o que foi sugerido, subir autonomia ou ligar canais externos, com as travas e as autorizações de `SEGURANCA.md`.

## 7. Rotina de operação

- **Central de comando (`/comando`)**: "Precisa de você" primeiro. Depois, falhas, aprovações pendentes e consumo de IA.
- **Tarefas de agente aguardando revisão** (`waiting_human`): revisar e resolver ou rejeitar.
- **Aprovações**: decidir antes de expirar (48 horas por padrão).
- **Falhas de job**: conferir `jobs` com `status = 'failed'` e `last_error`. Reprocessar por tela ou por SQL com autorização.
- **Fontes com erro de coleta** (`/sinais/fontes`): reprocessar ou desativar a fonte.
- **Consumo de IA**: conferir `ai_usage` no mês; o teto é `OPENAI_MONTHLY_TOKEN_LIMIT` ou o da operação.

Consultas de diagnóstico úteis (somente leitura):

```sql
select kind, status, count(*) from public.jobs group by kind, status order by kind, status;
select agent, status, count(*) from public.agent_tasks group by agent, status order by agent, status;
select status, count(*) from public.approvals group by status;
```

## 8. Observabilidade

- Logs em JSON, uma linha por evento, em stdout (sucesso) e stderr (erro). Exemplos e campos em `docs/operacao.md`.
- Há `/api/health` e alertas internos (2.1, ainda não publicados); não há agregação de logs nem métrica externa. Quem monitora precisa coletar os logs do contêiner ou da Vercel.
- Tabelas com trilha: `jobs`, `agent_runs`, `tool_calls`, `ai_usage`, `webhook_events`, `source_runs` (coleta de fontes), `audit_log`.

## 9. Backup e chaves

- O banco fica no Supabase. O servidor guarda só o `.env` e os contêineres.
- **`APP_ENCRYPTION_KEY` precisa ser guardada em cofre de senhas.** Sem ela, os tokens cifrados não abrem.
- Backup do Supabase: conferir o que o plano inclui e testar a restauração (seção 4, passo 3).

## 10. Incidentes comuns

| Sintoma | Verificar | Ação |
|---|---|---|
| Lead do site não entra | Migração 0014 aplicada (`touchpoints`) | Aplicar a migração ou reverter o código |
| Mover oportunidade para ganho ou perda dá erro | Migração 0013 (`cadence_enrollments`) | Idem |
| Webhook do WhatsApp responde 401 ou 403 | Variáveis `WHATSAPP_APP_SECRET` e `WHATSAPP_VERIFY_TOKEN` | Corrigir a variável; a Meta reentrega por até 7 dias |
| Cron não roda | `CRON_SECRET` na Vercel e logs de `/api/cron` | Corrigir a variável e fazer redeploy |
| Agente travado em `running` | `agent_tasks` com `started_at` antigo | Após 10 minutos, o agendador marca como `failed`; reprocessar pela tela |
| IA não responde | Chaves e limite mensal de `ai_usage` | Sem chave ou no limite, o resultado é por regras; é o esperado |
| Coleta de fonte falha | `source_runs` e `signal_sources.health` | Desativar a fonte ou corrigir a URL |
