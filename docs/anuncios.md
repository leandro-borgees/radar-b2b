# Anúncios, atribuição e conversões

> **Atualização 26/12/2026:** documento histórico, com trechos superados. Pausa, reativação e verba agora podem ser feitas pelo app, com autorização em `/anuncios/autorizacoes` (não homologado).

Somente **Google Ads (Busca)** e **Instagram Ads**. Facebook, Messenger, Audience Network e Threads são bloqueados.
Conferência da documentação em 20/12/2026. Nenhuma chamada real a Google ou Meta foi feita: tudo abaixo está sem teste contra as APIs.

## Versões

| API | Versão | Uso |
|---|---|---|
| Google Ads API (REST) | v26 | `googleAds:mutate` (com `validateOnly`), `googleAds:search` (GAQL, `pageToken`) |
| Google Data Manager | v1 | `events:ingest`, `requestStatus:retrieve` |
| Meta Marketing / Conversions API | v27.0 | campanhas, conjuntos, criativos, anúncios, insights, `/{dataset}/events` |

## Pré-requisitos

Variáveis (acrescentar ao `.env.example` por quem cuida dele):

- `APP_ENCRYPTION_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_APP_URL`
- `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`
- `GOOGLE_ADS_DEVELOPER_TOKEN` (opcional: só enviado se definido)
- `META_APP_ID`, `META_APP_SECRET` (novas)
- `ALLOW_LIVE_ADS`, `ALLOW_LIVE_CONVERSIONS` (padrão `false`)

Google: projeto Cloud com Google Ads API e Data Manager API ativadas; nível de acesso adequado; URI de retorno
`<APP_URL>/api/oauth/google/callback`; escopos `adwords` e `datamanager`; ações de conversão do tipo `UPLOAD_CLICKS`
(uma para cotação qualificada, outra para venda).

Meta: app com `ads_management` e `ads_read` (contas de terceiros exigem App Review); URI de retorno
`<APP_URL>/api/oauth/meta/callback`; Página, ID do usuário do Instagram, dataset; para clique no WhatsApp, WABA e
dataset do WhatsApp (permissões `whatsapp_business_management` e `whatsapp_business_manage_events`).

O worker (`npm run worker`) importa métricas (últimos 7 dias, uma vez por dia) e envia conversões.

## Regras

- **Publicação:** exige `ALLOW_LIVE_ADS=true`, conexão `connected`, aprovação de um proprietário ainda ativo para o
  conteúdo atual (hash de canal, nome, conta, verba e rascunho) e clique do proprietário. Sem isso: simulação
  registrada no histórico. Tudo é criado **pausado**; pausa, reativação e verba podem ser feitas pelo app com autorização;
  o app não sincroniza edições feitas na plataforma (duplique para um novo rascunho).
- **Google:** um único mutate atômico, precedido de `validateOnly`. Display e parceiros de pesquisa desligados
  (parceiros de pesquisa podem ser ligados no rascunho). Negativas da campanha são repetidas em cada grupo.
  Lance `manualCpc`. Localização é obrigatória. Declaração fixa: não contém propaganda política da UE.
- **Instagram:** `publisher_platforms=["instagram"]`, posições só `stream`, `story`, `reels`; nunca
  `placement_soft_opt_out`. Objetivo `OUTCOME_TRAFFIC`, verba no conjunto, destino site. Depois de criar o
  conjunto, o app lê `effective_publisher_platforms` e `effective_instagram_positions`; se ausentes ou diferentes,
  não cria o anúncio e marca erro.
- **Conversões:** só cotação qualificada e venda ganha; um evento por oportunidade e tipo; `event_id` estável.
  Só identificadores de clique (sem e-mail/telefone): Google `gclid`/`gbraid`/`wbraid`; Meta `ctwa_clid`, ou
  `fbclid` quando a origem é anúncio do Instagram. Origem de anúncio sem identificador: `skipped` com motivo.
  Origem sem anúncio (manual, evento, importação, site sem clique): nenhuma linha, porque `provider` é obrigatório
  e atribuir um seria inventar. Venda na Meta sem proposta aprovada (sem valor): `skipped`.
  Janela: Meta 7 dias; Google 90 dias. **Aceito não é conversão atribuída.**
  Valor da venda: proposta aprovada mais recente da oportunidade.
  Na Meta, tentativa sem resposta clara (timeout, 5xx) fica pendente e **não é reenviada**. 401/403 marcam a
  conexão com erro e o evento é reenviado depois de corrigida.
- **Métricas:** API substitui arquivo no mesmo dia; CSV não sobrescreve API; diferença entre total da campanha e
  soma dos anúncios vira linha "não atribuída". No Instagram, só linhas com `publisher_platform=instagram`.
  Termos de pesquisa são consultados na hora, até 100, e não são guardados.

## Formulários de lead

- Google: `POST /api/webhooks/google-leads/<id da conexão>`, autenticado por `google_key` (derivada de
  `APP_ENCRYPTION_KEY`; a tela de contas mostra ao proprietário). Não exige OAuth.
- Meta: `/api/webhooks/meta-leads`, com `META_LEADS_VERIFY_TOKEN` e `X-Hub-Signature-256` (`META_APP_SECRET`).
  O lead é lido com o token da Página, obtido com o token da conexão que tem o mesmo `pageId`.
  Permissões: `leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`,
  `pages_manage_ads` (além das de anúncios); a Página precisa assinar `leadgen` em `subscribed_apps`.
- Cada lead vira empresa (se informada), contato e oportunidade "Interesse confirmado", com as respostas no
  histórico. A permissão de WhatsApp não é concedida nem alterada. Leads de teste não entram no CRM.
- Não testado contra as APIs reais.

## Confirmado na documentação oficial

- Criação de campanha de Busca (`containsEuPoliticalAdvertising` obrigatório), limites do anúncio responsivo,
  palavras e negativas em grupo, escopo `adwords`, paginação do `search`, idioma português 1014.
- Data Manager: corpo de `events:ingest`, `validateOnly`, escopo, `requestStatus:retrieve` e seus estados.
- Meta: valores de posicionamento e `effective_*`, `placement_soft_opt_out`, `validate_only` em campanha e conjunto,
  `special_ad_categories`, `is_adset_budget_sharing_enabled`, troca por token de longa duração, janela de 7 dias,
  formato do `fbc`, payload `business_messaging` do WhatsApp.

## Não confirmado (validar antes de ligar as flags)

1. **Exigência de facebook.** A referência de posicionamento diz que `publisher_platforms`, se informado, precisa
   incluir facebook. Se for aplicado, o `validate_only` do conjunto falha e a publicação no Instagram fica
   bloqueada. O app nunca acrescenta facebook.
2. **Clique para WhatsApp só no Instagram:** não documentado; publicação bloqueada.
3. Unidade de `daily_budget` da Meta: o app envia centavos (menor unidade); a página lida não afirma isso.
   **Conferir o valor no gerenciador antes de ativar a primeira campanha.**
4. `targeting_automation.advantage_audience`: não enviado. A Meta pode exigir; o erro aparecerá na validação.
5. Onde a Graph devolve `effective_*` na leitura do conjunto; `validate_only` em anúncios; `instagram_user_id` no
   criativo; `call_to_action` `LEARN_MORE`; campos de `insights` e o `breakdowns=publisher_platform`; envio do token
   no cabeçalho `Authorization`.
6. Google: corpo de `googleAds:mutate` (`mutateOperations`, `validateOnly`), nomes temporários, critérios de
   localização/idioma, `explicitlyShared`; campos GAQL de métricas e `search_term_view`; renovação por
   `refresh_token`; necessidade do developer token; ID geográfico do Brasil (o usuário informa).
7. Data Manager: `accountType=GOOGLE_ADS`, `eventSource=OTHER` para evento de CRM, janela de envio (os 90 dias vêm
   da Central de Ajuda), consentimento (não é enviado porque não é coletado; avaliar antes de ligar).
8. CAPI para site com `action_source=system_generated` e `fbc`: correspondência e uso em otimização não confirmados.

## Limitações conhecidas

- O OAuth da Meta não pede `whatsapp_business_manage_events`; o envio por `ctwa_clid` provavelmente falhará por
  permissão até o app ter esse acesso e o escopo ser acrescentado.
- Uma falha de rede no meio da publicação na Meta pode deixar objeto pausado órfão; confira o gerenciador.
- Se o processo cair durante a publicação, o status fica `publishing`: confira a plataforma e duplique a campanha.
- Com várias contas conectadas do mesmo provedor, a conversão usa a primeira (não há vínculo oportunidade-conta).
- `conversion_events.sent_at` de um evento pendente guarda a última tentativa.
- Termos e conversões não têm paginação (limites de 100 e 50).

> Pendência: `docs/integracoes.md` registra que o developer token do Google Ads teria sido descontinuado em 09/09/2026. Confirme na conta antes de tratar `GOOGLE_ADS_DEVELOPER_TOKEN` como obrigatório.
