# Operação

> **Atualização 26/12/2026:** documento histórico, com trechos superados. Ver `radar-2.1/ATIVACAO_AGEU.md` e `radar-2.1/SEGURANCA.md`.

Este documento descreve a operação do Radar B2B com base no código do repositório. Itens marcados como "não verificado" não foram testados em ambiente real. Nada foi verificado ao vivo com WhatsApp, Google, Meta ou OpenAI, nem em navegador. Ver `docs/matriz-requisitos.md`.

## Componentes

- **Aplicação web (Next.js)**: telas internas, páginas públicas, rotas de API e webhook do WhatsApp.
- **Worker**: processo separado (`npm run worker`) que executa os jobs e o agendador.
- **Supabase**: Postgres com RLS, Auth, Storage (buckets `catalog` e `private-files`).
- **Provedores externos**: WhatsApp Cloud API, Google Ads API, Google Data Manager, Meta Marketing e Conversions API, OpenAI (opcional).

## Worker e agendador

### Como roda

- `npm run worker` executa `src/worker/index.ts` com `tsx --env-file=.env.local`.
- Cada ciclo (a cada 30 s, sem `--once`) faz, nesta ordem:
  1. Roda o `schedule` de cada módulo (`radar`, `whatsapp`, `ads`, `reactivation`). Erros do agendador são registrados como log e não param o ciclo.
  2. Chama `claim_jobs(10)`: marca até 10 jobs como `running` e incrementa `attempts`.
  3. Executa cada job. Em sucesso, grava `status = done` e `last_error = null`.
- `claim_jobs` pega jobs `pending` com `run_at` vencido e também jobs `running` sem `locked_at` há mais de 10 minutos (reprocessa travamentos).
- Em erro: se `attempts >= max_attempts` (padrão 5), o job vira `failed`. Caso contrário, volta a `pending` com `run_at` adiado em `30 · 2^(attempts-1)` segundos, limitado a 3600 s. `last_error` recebe a mensagem, truncada em 500 caracteres.
- Job sem executor (tipo desconhecido) falha com "Sem executor para <tipo>".

### Jobs cadastrados

| Módulo | Tipo | Quando é enfileirado | Observação |
|---|---|---|---|
| radar | `radar.collect` | Fontes com coleta permitida, não desativadas e com `next_run_at` vencido (até 500 por ciclo). Uma por fonte por dia, no fuso da operação. | Chave de deduplicação `radar:<fonte>:<dia>`. |
| whatsapp | `whatsapp_sequence_step` | Passos de sequência com `next_at` atrasado há mais de 2 h (até 100). Também ao iniciar uma sequência. | Chave por sequência e passo. |
| whatsapp | `whatsapp_scheduled_send` | Ao agendar um envio pela tela. | Chave `wa:send:<mensagem>`. |
| ads | `ads.conversion` | Só com `ALLOW_LIVE_CONVERSIONS=true`: até 200 conversões pendentes sem tentativa, no máximo uma por hora. | Chave por evento e hora. |
| ads | `ads.import` | Uma vez por dia para cada conexão `google_ads` ou `instagram_ads` conectada. Importa os últimos 7 dias. | Chave por conexão e dia. |
| reactivation | (nenhum) | Não há handler nem agendador. `src/modules/reactivation/jobs.ts` é vazio. | Não verificado se a automação de reativação depende de outro caminho. |

### Regras de deduplicação

- `enqueue` usa `upsert` com `onConflict: dedupe_key` e `ignoreDuplicates`. Um job com a mesma chave não é criado de novo, mesmo que o anterior já esteja `done` ou `failed`.
- Por isso, para reexecutar um job com chave antiga, é preciso alterar a linha existente (ver reprocessamento) e não criar outra com a mesma chave.

## Observabilidade

### Logs

O worker escreve uma linha JSON por evento, em `stdout` (sucesso) ou `stderr` (erro):

- Sucesso de job: `{"level":"info","job":"<id>","kind":"<tipo>","status":"done"}`
- Erro de job: `{"level":"error","job":"<id>","kind":"<tipo>","final":<bool>,"message":"..."}`. `final: true` indica que o job foi para `failed`.
- Erro de agendador: `{"level":"error","scheduler":"..."}`.
- Erro do ciclo: `{"level":"error","tick":"..."}`.
- Webhook do WhatsApp: `{"level":"error","webhook":"whatsapp","message":"..."}`.
- Outros pontos usam `console.error` com texto simples (por exemplo, falha ao auditar, anexo de cotação, CRM da cotação e conversões de anúncios com JSON próprio).

Não há agregação de logs, métricas, alertas ou endpoint de saúde no repositório. Quem monitora precisa coletar `stdout`/`stderr` do processo worker e do servidor web.

### Tabela `jobs`

Colunas úteis: `id`, `workspace_id`, `kind`, `payload`, `dedupe_key`, `status` (`pending`, `running`, `done`, `failed`, `cancelled`), `attempts`, `max_attempts`, `run_at`, `locked_at`, `last_error`, `created_at`.

Consultas de leitura para diagnóstico (rodar no SQL do Supabase, com cuidado):

```sql
-- Jobs que esgotaram as tentativas
select id, workspace_id, kind, attempts, max_attempts, last_error, created_at
from public.jobs where status = 'failed' order by created_at desc limit 50;

-- Jobs pendentes atrasados ou presos em running
select id, kind, status, attempts, run_at, locked_at, last_error
from public.jobs
where (status = 'pending' and run_at < now() - interval '15 minutes')
   or (status = 'running' and locked_at < now() - interval '10 minutes')
order by run_at;
```

### Auditoria

`audit_log` registra inserções, alterações e exclusões nas tabelas com gatilho de auditoria, e ações manuais via `audit(...)` (por exemplo, `export_csv` e `accept_invite`). Leitura restrita ao proprietário (política `audit_read`). Tela: `/configuracoes/auditoria`.

## Reprocessamento

- **Não existe tela nem comando para reprocessar jobs.** Nenhuma ação no código reenfileira um job `failed`. O procedimento abaixo é manual.
- Procedimento para um job `failed` depois de corrigir a causa (executar no banco, após confirmação):
  1. Ler `last_error` e confirmar que a causa foi resolvida.
  2. Atualizar a linha: `status = 'pending'`, `attempts = 0`, `run_at = now()`, `last_error = null`.

  O `attempts` precisa voltar a zero. O `claim_jobs` incrementa `attempts` antes de executar, e a falha final é decidida com `attempts >= max_attempts`. Sem zerar, o job falha de novo na primeira tentativa.
- **Conversões na Meta não são reenviadas automaticamente quando o resultado é incerto.** Uma tentativa sem resposta clara (timeout ou 5xx) fica pendente, com aviso para conferir no Gerenciador de Eventos. Antes de reenviar qualquer conversão, confira no provedor se ela já chegou (regra em `docs/anuncios.md`).
- **Itens idempotentes por desenho:** ingestão do radar (reprocessar não duplica), eventos de entrada do WhatsApp (reentregas são ignoradas, item que falhou antes é reprocessado) e importação de reativação (reenviar o mesmo arquivo após falha reprocessa sem duplicar).
- Mensagens de WhatsApp com status `failed` ou `blocked`: a reemissão pela tela não foi inspecionada. Não verificado.

## Exportação de dados

| Rota | Quem acessa | O que exporta |
|---|---|---|
| `GET /empresas/exportar?tipo=empresas` | Proprietário e gestão comercial | Empresas: nome, documento, domínio, cidade, UF, outros nomes, data. Até 1000 linhas por página, sem limite total. Registra `export_csv` na auditoria. |
| `GET /empresas/exportar?tipo=contatos` | Proprietário e gestão comercial | Contatos, incluindo **e-mail e telefone**, origem e permissão de WhatsApp. Registra `export_csv`. |
| `GET /relatorios/export?de=&ate=` | Proprietário, gestão comercial, financeiro | Vendas ganhas (com valor e custo) e gastos de mídia por dia. Não inclui dados de contato. Linhas de demonstração são marcadas como DEMONSTRAÇÃO. |

- Os arquivos são CSV em UTF-8, com `Cache-Control: no-store`.
- O código não define prazo de retenção nem controle de quem baixou o arquivo além da auditoria de empresas e contatos. Quem baixa contatos é responsável por guardar o arquivo com segurança.

## Backup e rollback

- **Backup:** não há mecanismo de backup no repositório. Os backups do banco dependem do plano do Supabase. Este documento não confirma qual plano está em uso nem quais backups estão ativos. Verifique no painel do projeto antes de assumir qualquer janela de recuperação.
- **Migrações:** são incrementais e não têm arquivos de desfazer. Para desfazer um efeito de migração, a alternativa é uma nova migração corretiva ou a restauração de um backup, conforme o plano. Antes de aplicar a 0005, confirme o estado do banco e tenha um backup.
- **Código:** a reversão da aplicação depende da hospedagem escolhida. Não há configuração de deploy no repositório. Verificar o procedimento da hospedagem antes de publicar.
- Não há objetivo de tempo de recuperação (RTO) nem de perda de dados (RPO) definidos no repositório. Não defina esses valores sem confirmar o plano e o procedimento.

## Publicação

### Aplicação web

- Build com `npm run build` e execução com `npm start`, ou equivalente na hospedagem escolhida. O repositório não traz configuração de hospedagem específica.
- `next.config.ts` eleva o limite de corpo de Server Actions para 26 MB.
- Defina `NEXT_PUBLIC_APP_URL` com a URL pública (HTTPS). Ela entra nos links de convite, nas URLs de retorno do OAuth (`<APP_URL>/api/oauth/google/callback` e `<APP_URL>/api/oauth/meta/callback`) e no domínio do app.
- O proxy (`src/proxy.ts`) ignora `api/webhooks`. A rota `/api/webhooks/whatsapp` precisa ser alcançável pela Meta por HTTPS.

### Worker

- Roda como processo separado, sempre ativo. Não é uma função sob demanda: ele é o que executa os jobs e o agendador.
- O script `worker` usa `tsx` (dependência de desenvolvimento) e lê `.env.local` pela opção `--env-file`. Num servidor sem esse arquivo, o comando falha. Ou se garante o arquivo no servidor, ou se ajusta o comando para usar variáveis do ambiente, e se garante que `tsx` está instalado. Não há nada no repositório que faça isso automaticamente.
- Após mudar variáveis, reinicie o worker. Ele lê o ambiente ao iniciar.

### Antes de publicar

- Confirmar o estado das migrações, principalmente a 0005 (ver README).
- Preencher as variáveis de produção. Manter `ALLOW_LIVE_SEND`, `ALLOW_LIVE_ADS` e `ALLOW_LIVE_CONVERSIONS` como `false` até haver autorização expressa.
- Rodar `npm test` e `npm run lint`. Rodar `npm run typecheck` e `npm run build` no ambiente de publicação (não foram executados nesta documentação).
- Fazer o primeiro acesso do proprietário (ver README: há uma lacuna de senha).

## Configuração de canais

### WhatsApp

1. Proprietário acessa `/whatsapp/conexao`.
2. Informa o nome de exibição, o ID do número (`phone_number_id`), o ID da conta WhatsApp Business e um token de sistema com as permissões `whatsapp_business_management` e `whatsapp_business_messaging` (versão da API `v27.0`). O token é cifrado com `APP_ENCRYPTION_KEY`.
3. "Verificar e salvar" grava a conexão. "Verificar saúde" consulta a API. "Inscrever webhooks" faz `POST` em `subscribed_apps` na conta.
4. Configure o webhook na Meta: URL `https://<APP_URL>/api/webhooks/whatsapp`, token igual a `WHATSAPP_VERIFY_TOKEN`, e assinatura com `WHATSAPP_APP_SECRET`.
5. Sem `ALLOW_LIVE_SEND=true` e sem conexão `connected`, todo envio é gravado como **simulado** ("SIMULADO: nenhuma mensagem foi enviada").
- O cadastro incorporado (Embedded Signup) **não está disponível**; a conexão é manual.
- Não confirmado (ver `docs/integracoes.md`): fluxo de opt-in detalhado, limites de envio e regras de janela de 24 h com modelos aprovados. A elegibilidade (`eligibility.ts`) aplica cadência e limites no código. Não verificado com a Meta.

### Google Ads (Busca)

1. No projeto Google Cloud: ativar Google Ads API e Data Manager API. Criar o cliente OAuth. Registrar a URI de retorno `<APP_URL>/api/oauth/google/callback`. Escopos: `adwords` e `datamanager`.
2. Criar no Google Ads duas ações de conversão do tipo `UPLOAD_CLICKS`: uma para cotação qualificada e outra para venda. Os IDs entram na conexão (`qualifiedActionId` e `saleActionId`).
3. Definir `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` e, se houver, `GOOGLE_ADS_DEVELOPER_TOKEN`.
4. Proprietário acessa `/anuncios/conexoes` e conecta a conta. O fluxo passa por `/api/oauth/google`.
- **Pendência:** `docs/integracoes.md` registra que o developer token foi descontinuado em 09/09/2026 e que o acesso passou a ser por projeto. `docs/anuncios.md` ainda lista o token como necessário. Confirmar na documentação atual da Google antes de depender dele.
- Nenhuma chamada real foi feita à API do Google (`docs/anuncios.md`).

### Instagram Ads (Meta)

1. Criar o app na Meta com `ads_management` e `ads_read`. Contas de terceiros exigem App Review.
2. Registrar a URI de retorno `<APP_URL>/api/oauth/meta/callback`.
3. Definir `META_APP_ID` e `META_APP_SECRET`.
4. Proprietário conecta a conta em `/anuncios/conexoes` (fluxo `/api/oauth/meta`). Informar Página, ID do usuário do Instagram e, para conversões, o dataset.
5. Para conversões pelo WhatsApp (`ctwa_clid`), são necessários WABA, dataset do WhatsApp e permissões `whatsapp_business_management` e `whatsapp_business_manage_events`. **Limitação conhecida:** o OAuth atual não pede `whatsapp_business_manage_events`, então esse envio provavelmente falhará por permissão até o escopo ser acrescentado.
- Só Instagram é publicado (`publisher_platforms = ["instagram"]`, posições `stream`, `story`, `reels`). Facebook, Messenger, Audience Network e Threads são bloqueados.

### Domínio próprio (sites)

1. Proprietário cadastra o domínio em `/site` (sem protocolo nem caminho; a normalização remove ambos).
2. O registro TXT esperado pelo código tem nome `_radar-verify.<domínio>` e valor `radar-verify=<token>` (funções `txtName` e `txtValue` em `src/modules/site/hosts.ts`). Confirme na tela de domínios o token exato a usar. Criar o registro no DNS é responsabilidade de quem administra o domínio, fora do código.
3. "Verificar DNS" consulta o TXT. Se encontrado, marca o domínio como verificado (a propagação pode levar horas).
4. Só domínios verificados são atendidos pelo site público (o proxy reescreve para `/s/<slug>`).
5. "Incorporação": o proprietário decide se o site pode ser exibido em outro site. Isso gera o `frame-ancestors` apenas para os domínios permitidos.
- Não verificado em ambiente real com DNS e HTTPS de produção.

## Autorizações antes de agir

As flags `ALLOW_LIVE_*` ligam ações com efeito externo. Padrão: todas `false`. Só o valor exato `"true"` liga cada uma.

| Flag | O que libera | Além da flag, o que mais é exigido | Sem a flag |
|---|---|---|---|
| `ALLOW_LIVE_SEND` | Envio real de mensagens pela WhatsApp Cloud API. | Conexão com status `connected`. | Registra "SIMULADO: nenhuma mensagem foi enviada". |
| `ALLOW_LIVE_ADS` | Criação real de campanhas na plataforma, sempre pausadas. | Conta conectada; aprovação de verba por proprietário ainda ativo para o conteúdo atual (hash do canal, nome, conta, verba e rascunho); clique do proprietário ao publicar. Campanha já publicada é bloqueada. | Registra "simulação" no histórico. Nada é enviado nem gasta verba. |
| `ALLOW_LIVE_CONVERSIONS` | Envio real de conversões ao Google (Data Manager) e à Meta. Também habilita o agendamento de `ads.conversion`. | Conexão ativa; evento dentro da janela (Meta 7 dias, Google 90 dias); só cotação qualificada e venda ganha, com identificador de clique. | Registra "SIMULAÇÃO: envio real desligado; nada foi enviado". Nenhum job de envio é criado. |

Regras que valem independentemente das flags:

- Antes de ligar qualquer flag, publicar uma campanha ou enviar uma mensagem real, é necessária autorização explícita da pessoa responsável pela operação, registrada fora do código. O código não substitui essa decisão.
- Publicar anúncio, gastar verba e enviar mensagem são ações com efeito externo e, na prática, irreversíveis. Confirme destinatário, valor e conteúdo antes.
- O app cria campanhas sempre pausadas. Ativação e mudanças posteriores são feitas no gerenciador da plataforma.
- O worker lê as flags ao iniciar. Reinicie-o após mudar o valor.

### Pendências a validar antes de ligar `ALLOW_LIVE_ADS` ou `ALLOW_LIVE_CONVERSIONS`

Lista de `docs/anuncios.md`, resumida:

1. Se a Meta exige `facebook` em `publisher_platforms`. Se exigir, a publicação no Instagram fica bloqueada.
2. Clique para WhatsApp só no Instagram: não documentado; a publicação é bloqueada.
3. Unidade do `daily_budget` da Meta (o app envia centavos). Conferir no gerenciador antes da primeira campanha.
4. `targeting_automation.advantage_audience` não é enviado; a Meta pode exigir.
5. Campos de leitura de `effective_*`, `validate_only` em anúncios, `call_to_action` `LEARN_MORE` e formato de `insights`.
6. Google: corpo de `googleAds:mutate`, critérios de localização e idioma, ID geográfico do Brasil (informado pelo usuário).
7. Data Manager: `eventSource=OTHER`, janela de envio, consentimento (não coletado; avaliar antes de ligar).
8. CAPI para site com `action_source=system_generated` e `fbc`: correspondência e otimização não confirmadas.

Limitações conhecidas (`docs/anuncios.md`): falha de rede durante a publicação na Meta pode deixar objeto pausado órfão; processo que cai no meio da publicação deixa a campanha em `publishing` (conferir a plataforma antes de tentar de novo); com várias contas do mesmo provedor, a conversão usa a primeira conta conectada; "aceito" não significa conversão atribuída.
