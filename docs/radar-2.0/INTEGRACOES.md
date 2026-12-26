# Integrações

> **Atualização 26/12/2026:** documento histórico, com trechos superados. Ver `../radar-2.1/INTEGRACOES.md`.

Estado em 25/12/2026. Nenhuma integração externa foi exercitada contra o serviço real nesta documentação, e não foram feitas chamadas de rede para conferir versões ou escopos (regra desta tarefa). Quando o código fixa uma versão, ela está citada abaixo como está no código, sem confirmação atual.

Conferência oficial feita em 20/12/2026 está em `docs/integracoes.md`. Esse arquivo é anterior ao Radar 2.0 e tem trechos desatualizados (por exemplo, diz que as migrações estão até a 0006). Regras de anúncios e conversões estão em `docs/anuncios.md`, que também tem trechos desatualizados. Use os dois como referência de origem, não como estado atual.

## 1. Mapa

| Provedor | Uso no Radar | Entradas (env ou tabela) | Estado |
|---|---|---|---|
| Supabase | Banco Postgres com RLS, Auth, Storage (buckets `catalog` e `private-files`), RPC | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Código pronto; migrações 0011 a 0020 aplicadas em produção; não exercitado com PostgREST, Auth e Storage reais |
| Vercel | Hospedagem e cron `/api/cron` (`* * * * *`) | `CRON_SECRET`, `NEXT_PUBLIC_APP_URL` | Não publicado; cron por minuto exige o plano Pro (ver `docs/publicacao-vercel.md`) |
| WhatsApp Cloud API (Meta, Graph) | Webhook de entrada, envio, modelos, sequências | `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, conexão em `connections` (provider `whatsapp`) | Bloqueado externamente: não verificado ao vivo; envio simulado sem `ALLOW_LIVE_SEND=true` |
| Meta Marketing API e Lead Ads (Graph v27.0 no código) | OAuth, webhook de leads, criação de campanha pausada | `META_APP_ID`, `META_APP_SECRET`, `META_LEADS_VERIFY_TOKEN`, conexão `instagram_ads` | Bloqueado externamente: app e permissões na Meta; criação real só com `ALLOW_LIVE_ADS=true` |
| Meta Conversions API | Envio de conversões de WhatsApp e lead | Mesmas credenciais da Meta | Bloqueado externamente; envio real só com `ALLOW_LIVE_CONVERSIONS=true` |
| Google OAuth | Autorização das contas de anúncios | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | Bloqueado externamente |
| Google Ads API (v26 no código) | Leitura de métricas, mutações pausadas, conversões | `GOOGLE_ADS_DEVELOPER_TOKEN` (opcional no código), `customerId`, `loginCustomerId` | Bloqueado externamente; ver nota 3.2 |
| Google Data Manager API | Envio de eventos de conversão (`datamanager.googleapis.com/v1`) | Mesmo OAuth; `ALLOW_LIVE_CONVERSIONS` | Bloqueado externamente |
| Google (webhook de leads) | Leads de formulário do Google Ads | `connections` (provider `google_ads`), chave derivada por conexão | Código pronto; não exercitado |
| OpenAI (Responses API) | IA de texto, quando não há chave da Anthropic | `OPENAI_API_KEY`, `OPENAI_MODEL` (ambos), `OPENAI_MODEL_ECONOMY` | Opcional; não chamado nesta documentação |
| OpenAI (Images API) | Imagem paga do estúdio | `OPENAI_API_KEY`, `OPENAI_IMAGE_MODEL`, `ALLOW_LIVE_MEDIA=true`, aprovação | Desligada por padrão |
| Anthropic (Claude) | IA de texto e agentes, prioridade sobre a OpenAI | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_MODEL_STANDARD`, `ANTHROPIC_MODEL_ECONOMY` | Opcional; não chamado nesta documentação |
| PNCP (API pública de consulta) | Contratações com propostas abertas e itens de editais | Nenhuma chave | Código pronto; diário; termos com ruído (ver nota 3.6) |
| Minha Receita (`minhareceita.org`) | Dados públicos de CNPJ | Nenhuma chave | Sem garantia de disponibilidade, segundo o próprio código |
| IBGE (localidades) | Lista de municípios por UF | Nenhuma chave | Código pronto |
| Sites das empresas e organizadores de feiras | Leitura de contatos e sinais | Nenhuma | Só por `fetchAllowed` (robots, rede interna bloqueada) |
| Portaria PREF 1.617/2026 (SP) | Origem do calendário 2027 | Nenhuma | Dados inseridos no código; datas a reconferir |
| `wa.me` | Link manual para abrir conversa no WhatsApp | Nenhuma | Não é API; a pessoa envia |

## 2. Regras gerais

- Toda chamada de saída passa pelo cliente do módulo, com tempo limite (IA: 30 a 45 s; coleta: limitada) e sem seguir redirecionamento para rede interna (ver `SEGURANCA.md`).
- Qualquer efeito externo tem trava própria (`ALLOW_LIVE_*`) e, quando for alteração ou gasto, aprovação consumida. Sem a trava, o resultado é simulação identificada na tela.
- Credenciais de conexão (tokens de OAuth e de WhatsApp) são cifradas com AES-256-GCM usando `APP_ENCRYPTION_KEY`, em `connection_secrets`. A chave precisa ser a mesma em todos os ambientes; trocá-la torna inúteis os tokens gravados.
- Não há integração de e-mail. Nenhum provedor de envio de e-mail está no código.

## 3. Notas por integração

### 3.1 Supabase

- Clientes: `userClient` (sessão do usuário, RLS) e `adminClient` (service role, só no servidor; recusa rodar no navegador). Ver `src/lib/supabase/`.
- Buckets: `catalog` (público, usado nas páginas do site) e `private-files` (privado, acesso por URL assinada). Uploads grandes (artes, anexos do funil, anexo do formulário público) vão direto ao Storage pelo navegador. Segundo `docs/publicacao-vercel.md`, fotos, logo, anexos de WhatsApp e planilhas passam pelo servidor com limite de 4 MB (limite da Vercel; não reconferido nesta documentação).
- Auth: convites de equipe por link próprio (`/convite/[token]`), recuperação de senha com PKCE (`src/app/senha`). Configuração de URLs e SMTP no painel do Supabase é pré-requisito (ver `OPERACAO.md`).

### 3.2 Google Ads e Google Data Manager

- Versão da API no código: `GOOGLE_API_VERSION = "v26"` (`src/modules/ads/google.ts`). `docs/integracoes.md` registra v26 como versão principal em 20/12/2026, com fim previsto em novembro de 2027.
- Pendência de acesso: o mesmo documento registra que o developer token foi descontinuado em 09/09/2026 e que o acesso passa a ser por projeto Google Cloud. O código ainda envia `developer-token` quando `GOOGLE_ADS_DEVELOPER_TOKEN` estiver definido. Confirmar o nível de acesso antes de qualquer tentativa real.
- Escopos no código: `adwords` e `datamanager`.
- Conversões: payloads em `src/modules/ads/conversion-payloads.ts` com `validateOnly` disponível. Envio real só com `ALLOW_LIVE_CONVERSIONS=true`.
- Leads de formulário: `POST /api/webhooks/google-leads/[connection]`. Autentica por `google_key`, comparado em tempo constante com chave derivada da conexão (HMAC com `APP_ENCRYPTION_KEY`). Resposta 4xx não é reenviada pelo Google; 5xx é.

### 3.3 Meta (Marketing, Lead Ads e Conversions)

- Versão no código: `META_API_VERSION = "v27.0"` (`src/modules/ads/meta.ts`).
- Criação de campanha: a estrutura é criada **pausada** (`published_paused`). `ALLOW_LIVE_ADS` desligado mantém tudo em simulação.
- Lead Ads: `POST /api/webhooks/meta-leads`. Verificação por `hub.verify_token` (`META_LEADS_VERIFY_TOKEN`) e assinatura `X-Hub-Signature-256` com `META_APP_SECRET`. Sem qualquer um dos dois, o webhook recusa.
- Pendências citadas em `docs/integracoes.md`: conflito na documentação sobre `publisher_platforms`, nota sobre `placement_soft_opt_out` e App Review para contas de terceiros. Nenhuma dessas pendências foi resolvida no código.

### 3.4 WhatsApp Cloud API

- Versão no código: `API_VERSION = "v27.0"` (`src/modules/whatsapp/meta.ts`).
- Webhook: `GET` faz a verificação com `hub.verify_token` (403 se não bater ou se a variável estiver vazia). `POST` valida `X-Hub-Signature-256` sobre o corpo bruto; sem `WHATSAPP_APP_SECRET`, recusa tudo.
- Idempotência: cada mensagem recebida gera uma chave em `webhook_events`; reentrega é reconhecida pela chave única (código `23505`).
- Envio: `src/modules/whatsapp/send.ts` (ponto único de envio) confere elegibilidade no servidor antes de qualquer coisa (descadastro, janela, horário, marketing, modelo) e só chama a API com `ALLOW_LIVE_SEND=true` e conexão em estado `connected`. Sem uma dessas condições, a mensagem fica como `recorded` com detalhe de simulação; nada sai.
- Sequências e automações (`whatsapp_sequence_step`) são adiadas enquanto a pausa geral estiver ligada (ver `AGENTES.md`, seção 7).
- Elegibilidade no envio (`src/modules/whatsapp/eligibility.ts`): janela de 24 horas desde a última mensagem recebida; fora dela, só modelo de provedor (`provider_template`); sem permissão registrada, fora da janela, o envio é bloqueado; há limite diário de envios por operação. Essas regras refletem a política citada em `docs/integracoes.md`, que não foi reconferida na documentação oficial nesta sessão.

### 3.5 OpenAI e Anthropic

- Claude: `@anthropic-ai/sdk` em chamada de mensagens com saída em JSON (`output_config.format`). Sem fallback de servidor (ver `AGENTES.md`, seção 4).
- OpenAI texto: `POST https://api.openai.com/v1/responses` com `store: false` e saída em JSON estrito.
- OpenAI imagem: `POST https://api.openai.com/v1/images/generations` (`src/modules/studio/image.ts`), com o modelo de `OPENAI_IMAGE_MODEL`. Sem as variáveis de imagem, o estúdio mostra o que falta; não chama o provedor.
- Os nomes de modelo no código são `claude-sonnet-5-6` e `claude-haiku-5-5`. Confirme os nomes e preços na documentação do provedor antes de usar em produção.

### 3.6 PNCP

- Consulta pública em `https://pncp.gov.br/api/consulta/v1/contratacoes/proposta` (lista de contratações com proposta aberta) e, para itens e arquivos de cada compra, em `https://pncp.gov.br/api/pncp/v1`.
- Sem chave. Não busca por palavra: a coleta lista as compras abertas e filtra por termos configuráveis (brindes, canetas, garrafas, agendas, kits e similares).
- Termos "kit" e "agenda" trazem ruído: "agenda" e "kit" aparecem em editais que não são de brindes. Revisão humana é obrigatória antes de criar oportunidade.
- Coleta diária, com job próprio (`signals.pncp`). Atas, contratos e PCA são consultados (`src/modules/tenders/extras.ts`); outras fontes de editais, não.

### 3.7 Fontes de sinais e de empresas

- Qualquer leitura de site externo usa `fetchAllowed` de `src/modules/radar/collect.ts`, que consulta `robots.txt`, recusa IP privado e metadados, limita bytes e tempo e não segue redirecionamento para rede interna. Não há como contornar login, CAPTCHA ou paywall no código.
- Minha Receita e IBGE são consultados para cadastro de empresas e municípios. Os dados de CNPJ não passam por validação de cobertura nem de licença nesta versão.
- Prefixos de CNAE de parceiros (`src/modules/partnerships/rules.ts`) não foram conferidos contra a tabela oficial do IBGE. Conferir antes de usar a classificação.

## 4. Fora do escopo desta versão

- Adaptador de API para alterar campanhas publicadas (verba, pausa). Hoje o executor responde `NO_ADAPTER` e a mudança precisa ser feita no gerenciador da plataforma.
- Provedor de vídeo. O tipo "Vídeo" existe no estúdio, sem chamada a provedor.
- Envio de e-mail, provedor de e-mail e SMTP próprio (o SMTP do Supabase é só para os e-mails de autenticação).
- Provedores pagos de enriquecimento (Econodata, Apollo e similares): só depois de teste de cobertura, licença e custo, com aprovação. Nenhum foi contratado nem integrado.
- LinkedIn: registro manual apenas.
- Marketplaces e diretórios (por exemplo, Guia Bríndice): só registro de canal, sem integração.
- Monitoramento de redes sociais e de dados privados: fora do escopo, por política do próprio prompt master.
