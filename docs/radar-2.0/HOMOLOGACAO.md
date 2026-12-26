# Homologação

> **Atualização 26/12/2026:** documento histórico, com trechos superados. PCA, atas e contratos agora são consultados, a pausa geral foi ampliada e as migrações vão até a 0021 (todas aplicadas). Estado atual em `../radar-2.1/`.

Estado em 25/12/2026.

**Nenhuma fase está homologada.** Todas as 12 fases estão como "implementado" (com testes locais) ou "parcial". Dependências externas estão como "bloqueado externamente". O Radar 2.0 não está pronto para produção: as migrações 0011 a 0019 já estão no Supabase (também a 0020, de permissões); o código foi publicado em 26/12/2026; falta abrir as telas contra o Supabase real, exercitar os serviços reais e configurar a operação.

Estados usados: **implementado** (código e testes locais passam), **homologado** (validado em ambiente real com dados descartáveis e com a pessoa responsável aceitando), **parcial** (faltam partes do critério), **bloqueado externamente** (depende de credencial, aprovação, contrato ou dado que não existe no repositório).

## 1. Verificação executada

| Verificação | Resultado em 25/12/2026 |
|---|---|
| `npx vitest run` | 47 arquivos, 656 testes passaram, 1 pulado, 1 todo (`tests/e2e/roteiros.test.ts`, roteiro 15) |
| `npm run lint` | sem erros |
| `npm run typecheck` (`next typegen` e `tsc --noEmit`) | sem erros |
| `npm run build` | passa, com variáveis fictícias (`tests/ui/env.sh`) |
| `tests/ui/crawl.ts` | telas abertas em Chrome sobre um Supabase falso local (seção 3.1) |

O que **não** foi feito nesta verificação:

- Nenhuma tela foi aberta contra um Supabase real. O roteiro 15 foi verificado só em parte (seção 3.1).
- Não houve chamada a PostgREST, Auth ou Storage reais. A RLS foi testada em PGlite com as migrações do projeto.
- Nenhuma integração externa foi exercitada (WhatsApp, Meta, Google, OpenAI, Anthropic, PNCP).
- As migrações 0011 a 0019 foram aplicadas no Supabase em 25/12/2026. O Radar 2.0 foi publicado no `main` em 26/12/2026 e está no ar; segue sem homologação com os serviços reais.
- Os scripts `scripts/e2e*.ts` não foram executados (gravam no Supabase).

## 2. Matriz das 12 fases

Evidência: arquivos principais, rotas, testes e commits. Os caminhos são relativos à raiz do repositório.

| Fase | Estado | Evidência (código, rotas, testes, commit) | Pendências e bloqueios |
|---|---|---|---|
| 1. Fundação multiagentes e central de comando | implementado | `src/modules/agents/` (runtime, registro dos 13 agentes, aprovações); `/comando`, `/agentes`, `/assistente`, `/configuracoes/radar`; migração 0011; `tests/agents.test.ts`, `tests/assistant.test.ts`, `tests/ai.test.ts`; roteiro 14; commits `83bf7b3`, `176d645`, `c61b388`, `331a811` | O plano do diretor inclui recomendações de anúncio, erros de conexão, autorizações a vencer, verba do mês, riscos e itens que precisam da pessoa (`tests/pause.test.ts`). Estados de carregamento e erro em `src/app/(app)/loading.tsx`, `error.tsx` e `global-error.tsx`. Telas não abertas no navegador. |
| 2. Radar de inteligência comercial | parcial | `src/modules/intel/`, `signals/`, `radar/`; `/radar` (fontes, revisões, importar, pesquisa), `/sinais`, `/sinais/fontes`, `/calendario`, `/concorrencia`; migrações 0010 e 0012; `tests/radar.test.ts` (18), `tests/signals.test.ts` (9), `tests/signals-ai.test.ts` (16), `tests/intel.test.ts` (13), `tests/zones.test.ts` (2), `tests/pncp.test.ts` (6); commit `6e6e6d2` | Nenhuma fonte de sinais real foi coletada. Calendário 2027: a Portaria PREF 1.617/2026 só dá meses para alguns feriados e há datas de feiras a reconferir. |
| 3. Inteligência empresarial e enriquecimento | implementado | `src/modules/contacts/` (busca no site, extração, validação, agente `enrichment`), `src/modules/companies/dossier.ts`, `src/modules/prospecting/` (CNPJ, IBGE, Minha Receita); `/empresas`, `/empresas/[id]`, `/empresas/contatos`, `/empresas/localizar`, `/empresas/qualidade`; migração 0012; `tests/contacts.test.ts` (10), `tests/enrichment.test.ts` (16), `tests/prospecting.test.ts` (10); roteiro 2; commits `ae21d19`, `1e54f97`, `f44c0f6` | Medição de precisão e completude com amostra real não feita (o prompt pede). Provedores pagos (Econodata, Apollo) não contratados. Minha Receita sem garantia de disponibilidade. |
| 4. Central comercial, CRM e lead score | implementado | `src/modules/scoring/` (score 0 a 100, classes A/B/C, SLA de inbound); `src/modules/crm/`; `/hoje`, `/vendas`, `/funil`, `/funil/triagem`; migração 0013 (colunas de score) e 0016; `tests/scoring.test.ts` (9), `tests/crm.test.ts` (17), `tests/sales-funnel.test.ts` (6), `tests/queue.test.ts` (2); commit `a819eaa` | SLA fixo seg–sex 9h às 18h, sem feriados. `/hoje` e `/vendas` carregam tabelas inteiras em memória. Horas de operação não são registradas, então indicadores de tempo humano economizado não existem. |
| 5. Prospecção inteligente e cadências | implementado | `src/modules/cadence/` (cadências padrão D0/D3/D7/D12 na prospecção, elegibilidade por canal, avanço que cria tarefas e rascunhos); `src/modules/crm/approach.ts`; `/cadencias`; migrações 0013 e 0016; `tests/cadence.test.ts` (16), `tests/approach.test.ts` (7); roteiro 5; commit `a819eaa` | Não há envio de e-mail no sistema (nenhum provedor no código). Ligação e e-mail geram tarefa para a pessoa. Sequências de WhatsApp (fase 6) são adiadas pela pausa geral. |
| 6. Atendimento comercial com IA | parcial; bloqueado externamente (WhatsApp) | `src/modules/attendance/` (agente `attendance`, uma tarefa por lead); `src/modules/whatsapp/` (envio, webhook, sequências, elegibilidade); `/atendimento`, `/atendimento/conhecimento`, `/whatsapp` e subrotas; `/api/webhooks/whatsapp`; `tests/attendance.test.ts` (11), `tests/whatsapp.test.ts` (15); roteiro 3; commit `3e94bea` | WhatsApp Cloud API não verificado ao vivo (aplicativo, número, modelos aprovados na Meta). Aviso de lead novo e de prazo vencido é só dentro do sistema (faixa em todas as telas comerciais, `src/modules/crm/lead-alert.ts`, atualizada ao navegar e a cada minuto); não há e-mail nem push. Recuperação de senha em `/senha` (`tests/password.test.ts`, `tests/password-pkce.test.ts`), dependente das URLs de autenticação no Supabase. |
| 7. Marketing de performance IA | parcial; bloqueado externamente | `src/modules/marketing/` (canais, atribuição, agente `traffic` que só recomenda); `src/modules/ads/` (executor, publicação pausada, leads de anúncios, conversões); `/marketing`, `/marketing/canais`, `/anuncios` e subrotas; `/api/webhooks/meta-leads`, `/api/webhooks/google-leads/[connection]`; migração 0014; `tests/marketing.test.ts` (19), `tests/ads.test.ts` (25), `tests/ad-leads.test.ts` (16); roteiro 6; commit `5e225b9` | Sem adaptador de API para alterar campanha publicada (`NO_ADAPTER`). Developer token do Google com situação pendente (ver `INTEGRACOES.md`, seção 3.2). Criação de campanha de Busca no Google não confirmada. Nada foi testado com contas reais. |
| 8. Estúdio criativo IA | parcial; bloqueado externamente | `src/modules/studio/` (briefings, rascunhos, verificação de alegações, imagem paga com aprovação); `/estudio` e subrotas; migrações 0014 e 0018; `tests/studio.test.ts` (6); roteiro 8; commit `80a726e` | Vídeo não conectado a nenhum provedor. Imagem exige `OPENAI_IMAGE_MODEL`, `OPENAI_API_KEY`, `ALLOW_LIVE_MEDIA=true`, aprovação consumida e worker. Custo de imagem não calculado (`cost_micros` nulo). Verificação de alegações é por padrões de texto. |
| 9. Propostas, catálogo e mockups com IA | implementado; dados da Ageu pendentes | `src/modules/sales/` (cotação, versões, preço e margem, arte), `src/modules/kits/`, `src/modules/production/`; `/catalogo` (com `pendencias`), `/kits`, `/artes`, `/cotacoes` (gerar, financeiro, pedido), `/producao`, `/site`; rotas públicas `/s/[slug]`, `/p/[token]`, `/arte/[token]`; migrações 0003, 0015, 0017; `tests/sales.test.ts` (12), `tests/kits.test.ts` (9), `tests/production.test.ts` (3), `tests/site.test.ts` (8), `tests/direct-upload.test.ts` (3); roteiro 4; commit `33fa234` | Catálogo e custos da Ageu não validados (relato de 76 produtos sem preço ou foto, não conferido no banco). Mockup é sempre simulação identificada. |
| 10. Parcerias e compras públicas | parcial | `src/modules/partnerships/` (classificação por CNAE e palavras), `src/modules/tenders/` (agente `tenders`, elegibilidade), `src/modules/signals/pncp*.ts`; `/parceiros`, `/licitacoes` e subrotas; migrações 0015 e 0019; `tests/partnerships.test.ts` (2), `tests/tenders.test.ts` (7), `tests/pncp.test.ts` (6), `tests/pncp-jobs.test.ts` (2); roteiro 13; commit `673c9b1` | Prefixos de CNAE não conferidos contra o IBGE. Termos "kit" e "agenda" trazem ruído. PCA, atas, contratos e outras fontes de editais não são monitorados. Nenhuma consulta real ao PNCP foi feita nesta verificação. |
| 11. Retenção, recompra e inteligência competitiva | parcial | `src/modules/retention/` (agente `retention`), `src/modules/reactivation/` (sem jobs registrados), carteira em `/carteira` e `/configuracoes/carteira`; `/reativacao` e subrotas; `tests/retention.test.ts` (5), `tests/reactivation.test.ts` (10), `tests/carteira.test.ts` (6); commit `586b768` | Carteira, métricas, relatórios e `/hoje` carregam tabelas inteiras em memória. Pedido importado e também entregue pelo Radar conta duas vezes na carteira. Bloqueio de contas protegidas desligado (decisão do dono, ver seção 6). Concorrência: a coleta de concorrentes não tem fonte real. |
| 12. Aprendizado, experimentos e otimização | parcial | `src/modules/learning/` (experimentos, estatística, relatórios do diretor, sugestões, agente `analyst`), `src/modules/reports/` (exportação CSV segura); `/resultados` (estratégia, experimentos, simulador), `/relatorios`; `tests/learning.test.ts` (6), `tests/reports.test.ts` (8); commit `586b768` | Não há modelo preditivo, o que é correto sem dados suficientes. Custo de imagem e horas de operação não entram nos indicadores. O simulador usa premissas editáveis, sem valores da Ageu. |

## 3. Matriz dos 15 roteiros

Roteiros da seção 20 do prompt master. Testes em `tests/e2e/roteiros.test.ts`, executados por Vitest com PGlite, com IA, HTTP, DNS e Storage simulados. O resultado "passa" vale para essa simulação, não para serviços reais.

| # | Roteiro | Testes (linha) | Resultado nesta verificação | Limite |
|---|---|---|---|---|
| 1 | Fonte permitida, sinal, dedupe, empresa, score, tarefa | 192, 233 | passa | Fonte simulada |
| 2 | Contato incorreto, nova pesquisa, revisão, contato validado | 255 | passa | Sem site real |
| 3 | Lead inbound, atendimento IA, qualificação, cotação | 282 | passa | IA simulada |
| 4 | Proposta aceita, arte, produção, financeiro, recompra | 309 | passa | Sem Storage real |
| 5 | Descadastro bloqueia cadência e envio, sem reentrada | 355, 398 | passa | Sem WhatsApp real |
| 6 | Campanha ou formulário, lead, venda, atribuição | 410 | passa | Sem anúncio real |
| 7 | Job falha, retry, recuperação, execução única, auditoria | 449, 464, 478, 489 | passa | Fila em PGlite |
| 8 | Criativo, revisão, exportação, associação à campanha | 504 | passa | Sem provedor de imagem |
| 9 | Verba expirada ou alterada bloqueia execução | 560, 575, 583 | passa | Sem plataforma real |
| 10 | Duas operações isoladas, cross-tenant recusado | 602 | passa | RLS em PGlite, não PostgREST |
| 11 | Prompt injection em fonte externa, ação insegura bloqueada | 644, 669, 682 | passa | IA simulada |
| 12 | IA sem chave, com erro ou no limite | 705, 712, 724 | passa | Sem provedor real |
| 13 | Parceiro e edital, revisão e tarefa, sem ação externa | 735 | passa | PNCP simulado |
| 14 | Configuração de agente, autonomia, pausa, cancelamento, logs | 763, 797 | passa | Sem navegador |
| 15 | Uso mobile e desktop das telas principais | `tests/ui/crawl.ts` (fora do `npm test`); `it.todo` mantido | **parcial**: telas abertas sobre Supabase falso | Sem Supabase real, sem aparelho real, sem enviar os formulários (seção 3.1) |

Total: 26 casos `it` e 1 `todo`, dentro dos 474 testes passados.

### 3.1 Roteiro 15: o que foi e o que não foi verificado (25/12/2026)

Como repetir (usa o Chrome ou o Edge já instalado; portas 3000, 54321 e 9333 livres; nada é baixado):

```
bash -c ". tests/ui/env.sh && npm run build && npx tsx tests/ui/crawl.ts docs/radar-2.0/telas"
```

`tests/ui/fake-supabase.ts` imita o necessário de PostgREST, Auth e Storage sobre PGlite com as migrações (a RLS vale, com o usuário dono). `tests/ui/seed.ts` cria dados marcados como `[FICTÍCIO]`: uma operação cheia e uma vazia (só com as etapas do funil). Sem chaves de IA, WhatsApp ou anúncios. O script imprime os problemas e não falha sozinho: leia a saída.

**Verificado** (464 aberturas, build de produção, Chrome sem janela):

- Login pela própria tela (com Auth falso, que aceita qualquer senha).
- Todas as telas de `src/app`, com os ids semeados, em 1280px e 375px; as listas e telas sem id também na operação vazia.
- Filtros e abas alcançados por links das telas (só em 375px).
- Id inexistente ou malformado nas rotas com parâmetro.
- Rotas que devolvem arquivo ou redirecionam (só status e cabeçalhos; `/api/cron` e webhooks só recusam sem segredo).
- Em cada tela: status, erros do servidor, do console e do banco falso, tela de erro, rolagem horizontal e conteúdo cortado. Na rodada final não sobrou nenhum desses apontamentos fora dos casos esperados (404 para o que não existe).
- Capturas de dez telas em `docs/radar-2.0/telas/`.

**Defeitos encontrados e corrigidos:**

- `/cotacoes/[id]` e o formulário de fonte em `/radar/fontes` tinham rolagem horizontal em 375px.
- `/atendimento/[id]` e `/whatsapp/[id]` mostravam tela de erro com id malformado; agora "não encontrada".
- `/api/oauth/google` e `/api/oauth/meta` sem `connection` respondiam 500; agora voltam para as conexões com aviso.

**Não verificado:**

- Supabase real: PostgREST, Auth, Storage, envio de e-mail e a renovação de sessão. O servidor falso é uma imitação e pode aceitar ou recusar consultas de forma diferente.
- Envio de formulários e server actions (salvar, aprovar, importar, publicar, enviar), exceto o login.
- Papéis diferentes de proprietário, aceite de convite, recuperação de senha completa, domínio próprio do site.
- Aparelho real, Safari, Firefox, toque, teclado virtual, orientação deitada e tema escuro.
- Acessibilidade e revisão visual de todas as telas (poucas capturas foram olhadas).
- Corrigido depois (26/12/2026): no celular o menu virou um botão que abre os grupos (conferido em 375px com teclado e Escape no Chrome sem janela; não em aparelho real nem com leitor de tela).

## 4. Guia de configuração da Ageu Brindes

Operação: slug `geobrindes`, nome "Ageu Brindes", Barueri/SP, site https://ageubrindes.com.br/ (citado no prompt). Nenhum valor abaixo foi confirmado pela Ageu. Quando o campo mostra um padrão do sistema, o padrão é do código ou do banco, não dado da empresa.

Legenda: **Não informado** = não há valor no repositório; a pessoa responsável precisa fornecer. **Padrão do sistema** = valor que já existe no código ou no banco e que precisa ser confirmado ou trocado.

### 4.1 Operação e acesso

| Campo | Onde | Situação |
|---|---|---|
| Nome e slug | `workspaces` (criado por `scripts/bootstrap.ts`) | Criado pelo bootstrap. Não confirmado se já existe no Supabase de produção. |
| Fuso e moeda | `workspaces.timezone`, `currency` | Padrão do sistema: `America/Sao_Paulo`, `BRL`. |
| Identidade visual | `workspaces.brand` (JSON) | Não informado. Vazio por padrão. |
| Proprietário | Convite por `npm run bootstrap -- --owner <email>` | Não informado (e-mail do proprietário). |
| Equipe e papéis | Convites em `/configuracoes/equipe` | Não informado (nomes, e-mails e papéis). |
| Parceiro de produção "Print Show" | `partners` (criado pelo bootstrap) | Padrão do bootstrap. Confirmar se é fornecedor real. Não é dado validado. |

### 4.2 Objetivos, ICP e radar (`radar_settings`)

| Campo | Situação |
|---|---|
| `goals` (objetivos) | Não informado. |
| `icp` e `icp_confirmed_at` (perfil ideal) | Não informado. O sistema pede confirmação do responsável. |
| `segments` (segmentos) | Não informado. |
| `regions` e `priority_zones` | Não confirmado. O prompt prioriza São Paulo, com foco na Zona Leste, sem excluir Grande SP, Barueri, Alphaville e Osasco. Confirmar. |
| `target_ticket_cents` (ticket desejado) | Não informado. |
| `target_margin_bps` (margem desejada) | Não informado. |
| `monthly_media_budget_cents` (verba mensal de mídia) | Padrão do sistema: 0. Não informado. |
| `ai_monthly_token_limit` | Vazio: usa o limite do servidor (`OPENAI_MONTHLY_TOKEN_LIMIT`, padrão 200.000). |
| `daily_capacity` (capacidade diária) | Padrão do sistema: 20. Não informado. |
| `score_weights` | Padrão do sistema: intenção 30, ICP 20, prazo 15, valor 15, contato 15, região 5 (igual ao prompt). |
| `automations_paused` | Padrão do sistema: `false`. Mas os agentes nascem desligados (seção 4.10). |

### 4.3 Regras comerciais (`workspaces.commercial_rules`)

**Estes valores estão gravados no banco com padrão do sistema. Não foram confirmados pela Ageu, e não devem ser usados como política comercial sem confirmação:**

| Regra | Padrão do sistema |
|---|---|
| Margem mínima (`min_margin_bps`) | 3.000 (30%) |
| Prazo de cotação (`quote_days`) | 2 dias |
| Prazo de arte (`art_days`) | 3 dias |
| Prazo de fornecedor (`supply_days`) | 7 dias |
| Prazo de personalização (`personalization_days`) | 5 dias |
| Prazo de transporte (`shipping_days`) | 5 dias |
| Folga (`buffer_days`) | 2 dias |

A tela `/configuracoes/operacao` altera esses valores. Não informado pela Ageu: se algum deles corresponde à política real.

### 4.4 Catálogo e custos

| Dado | Tabela | Situação |
|---|---|---|
| Produtos (nome, SKU, descrição, fotos reais, variações) | `products`, `categories` | Não validado. Relato de 76 produtos sem preço ou foto; não conferido no banco. Fila de enriquecimento em `/catalogo/pendencias`. |
| Custo | `product_commercials.cost_cents` | Não informado. |
| Faixas de preço por quantidade | `product_commercials.price_tiers` | Não informado. |
| Margem mínima por produto | `product_commercials.min_margin_bps` | Não informado. |
| Prazos de fornecedor, arte, personalização | `supplier_lead_days`, `art_days`, `personalization_days` | Não informado. |
| Frete e condições | `freight_note`, `conditions` | Não informado. |
| Técnica de personalização | `technique` | Não informado. |
| Kits por ocasião | `kits` | Não informado. |

Nada disso pode ser inventado para preencher o sistema.

### 4.5 Domínio e site

| Campo | Situação |
|---|---|
| Domínio próprio do site público | `domains` (host, `verification_token`, `verified_at`, `allow_embed`). Não informado. Verificação por DNS. |
| `NEXT_PUBLIC_APP_URL` | Não informado: domínio de produção do Radar. |
| URLs no Supabase (Auth) | Não configuradas nesta documentação: site URL e `/convite/*/confirmar`, `/senha/confirmar`. |
| SMTP próprio no Supabase | Não informado. |

### 4.6 Canais de aquisição (`channel_configs` e `connections`)

Estados possíveis em `channel_configs.status`: `not_connected`, `manual`, `partial`, `homologated`. Nenhum canal deve ser marcado como `homologated` sem a evidência da homologação (seção 2).

| Canal | Dados necessários | Situação |
|---|---|---|
| Site e formulário | Domínio (4.5) | Não informado. |
| WhatsApp (Cloud API) | Conta WABA, número, `phone_number_id`, token (cifrado em `connection_secrets`), `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, modelos de mensagem aprovados pela Meta | Não informado. Sem isso, nada sai (simulação). |
| Google Ads | OAuth (`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`), `GOOGLE_ADS_DEVELOPER_TOKEN` (situação pendente), identificador da conta (`customerId`) e da conta gerente (`loginCustomerId`) | Não informado. |
| Google Data Manager (conversões) | Mesmo OAuth | Não informado. |
| Meta (Instagram Ads e Lead Ads) | `META_APP_ID`, `META_APP_SECRET`, `META_LEADS_VERIFY_TOKEN`, página, conta de anúncios, conjunto de dados de conversões | Não informado. Contas de terceiros exigem App Review. |
| E-mail | Não há provedor no sistema | Não se aplica. |
| LinkedIn | Registro manual | Não se aplica. |
| Diretórios (ex.: Guia Bríndice) | Registro de canal, sem integração | Não se aplica. |

### 4.7 Chaves e variáveis de ambiente

Nomes conferidos: todos os que o código lê estão em `.env.example`. Valores não estão no repositório e não devem ser colocados nele.

| Variável | Papel | Situação |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Banco, Auth, Storage | Não informado nesta documentação. |
| `APP_ENCRYPTION_KEY` | Cifra dos tokens (32 bytes em base64) | Não informado. **Se já existir em produção, deve ser mantida.** |
| `CRON_SECRET` | Autoriza `/api/cron` (16 caracteres ou mais) | Não informado. |
| `NEXT_PUBLIC_APP_URL` | Base de links | Não informado. |
| `ANTHROPIC_API_KEY` ou par `OPENAI_API_KEY` + `OPENAI_MODEL` | IA de texto | Não informado. Sem chave, o sistema usa regras e mostra isso. |
| `AI_PROVIDER`, `ANTHROPIC_MODEL*`, `OPENAI_MODEL_ECONOMY` | Escolha de provedor e modelos | Opcional. Padrões: `claude-sonnet-5-6` e `claude-haiku-5-5`. |
| `OPENAI_MONTHLY_TOKEN_LIMIT` | Teto mensal de tokens | Padrão 200.000. |
| `OPENAI_IMAGE_MODEL`, `OPENAI_API_KEY`, `ALLOW_LIVE_MEDIA`, `STUDIO_IMAGE_DAILY_LIMIT` | Imagem paga | Não informado. Padrões: `ALLOW_LIVE_MEDIA=false`, limite diário 5. |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | Webhook do WhatsApp | Não informado. |
| `META_APP_ID`, `META_APP_SECRET`, `META_LEADS_VERIFY_TOKEN` | Meta | Não informado. |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_ADS_DEVELOPER_TOKEN` | Google | Não informado. |
| `ALLOW_LIVE_SEND`, `ALLOW_LIVE_ADS`, `ALLOW_LIVE_CONVERSIONS` | Travas de envio e publicação | Manter `false` até a homologação de cada canal. |

Chaves que faltam para a camada técnica funcionar em produção: `APP_ENCRYPTION_KEY`, `CRON_SECRET`, `NEXT_PUBLIC_APP_URL` e as chaves do Supabase. Para IA real: uma chave de IA. Para WhatsApp, Meta e Google: as respectivas credenciais.

### 4.8 Fontes de sinais e calendário

| Item | Situação |
|---|---|
| Fontes permitidas (`signal_sources`) | Não informado. Só entram fontes que a Ageu aprovar e que respeitem `robots.txt`. Nenhuma fonte real foi coletada. |
| Calendário 2027 (`calendar_events`) | Importado do código. Revisar: a Portaria PREF 1.617/2026 só dá meses para alguns feriados, e as datas de feiras devem ser reconferidas nos sites dos organizadores. |
| Termos de compras públicas (PNCP) | Lista padrão em `src/modules/signals/pncp.ts`. "kit" e "agenda" geram ruído. Decidir. |

### 4.9 Orçamento e anúncios

| Item | Situação |
|---|---|
| Verba mensal de mídia | Não informado. |
| Autorizações de anúncio (`ad_authorizations`: campanha, ações, verba máxima por dia, mudanças por dia, validade) | Não informado. Nenhuma autorização deve ser criada sem a decisão da pessoa responsável. |
| Teto de IA (mensal, por operação) | Padrão do servidor; a operação só pode reduzir. |

### 4.10 Agentes e autonomia

Todos os 13 agentes nascem desligados, em `suggest`. A configuração de cada um (ligar, autonomia, ferramentas desativadas, nível de modelo, horário de agenda, limites) é decisão da pessoa responsável, feita um por vez, depois de revisar o que cada um sugere.

### 4.11 Permissões e contas protegidas

| Item | Situação |
|---|---|
| Papéis da equipe | Não informado. |
| Bloqueio de conta protegida | Desligado por decisão do dono (migração 0008). Ver seção 6. |

## 5. Ações externas que dependem de autorização ou credenciais

Nenhuma destas ações foi feita. Cada uma exige autorização explícita da pessoa responsável, caso a caso.

| # | Ação | Quem autoriza ou fornece | Estado atual | Risco se feita sem cuidado |
|---|---|---|---|---|
| 1 | Aplicar migrações 0011 a 0019 no Supabase de produção | Responsável | Feito em 25/12/2026 | Nada: pré-requisito do deploy atendido |
| 2 | Backup do Supabase e teste de restauração | Responsável | Não feito | Perda de dados em caso de erro |
| 3 | Merge ou push para `main` | Responsável | Não feito | Push em `main` publica em produção |
| 4 | Configurar variáveis na Vercel ou na VPS (`CRON_SECRET`, `APP_ENCRYPTION_KEY`, `NEXT_PUBLIC_APP_URL`) | Responsável | Não feito | Tokens cifrados perdidos se a chave mudar |
| 5 | Plano da Vercel para cron de um minuto (Pro) | Responsável | Não confirmado | Cron não roda no Hobby |
| 6 | Criar e configurar app na Meta, conta WABA, número e modelos de mensagem | Responsável e Meta | Não feito | WhatsApp não envia |
| 7 | Acesso ao Google Ads (nível de acesso e developer token) | Responsável e Google | Pendente (`INTEGRACOES.md`, 3.2) | Conta de anúncio não conecta |
| 8 | Conectar contas de anúncio e autorizar escopos OAuth | Responsável (a própria pessoa autoriza) | Não feito | Acesso indevido a contas |
| 9 | Ligar `ALLOW_LIVE_SEND`, `ALLOW_LIVE_ADS`, `ALLOW_LIVE_CONVERSIONS` ou `ALLOW_LIVE_MEDIA` | Responsável, por canal | Todas `false` | Mensagem real para contato, verba gasta, conversão enviada |
| 10 | Chave de IA e cobrança do provedor | Responsável | Não feito | Custo sem controle (há teto por operação) |
| 11 | Imagem paga (`OPENAI_IMAGE_MODEL`) | Responsável | Desligada | Custo por imagem sem cálculo no sistema |
| 12 | Enriquecimento pago (Econodata, Apollo) | Responsável, com aprovação | Não contratado | Custo e licença sem avaliação |
| 13 | Domínio próprio, DNS, SMTP e URLs de autenticação no Supabase | Responsável | Não feito | Convites e recuperação de senha não funcionam |
| 14 | Criar o proprietário e convidar a equipe (`bootstrap --owner`) | Responsável | Não feito | Acesso de pessoa errada |
| 15 | Rodar `scripts/e2e*.ts` | Responsável, somente em projeto de teste | Não feito | Escrita no Supabase apontado por `.env.local` |
| 16 | Ligar agentes, agendas, coleta de fontes e PNCP diário | Responsável | Agentes desligados; o PNCP diário roda para toda operação sem fonte PNCP desligada | Coleta e gasto de IA sem controle |
| 17 | Enviar mensagem de WhatsApp a contatos reais | Responsável, por campanha ou mensagem | Não feito | Violação de opt-in ou de janela |
| 18 | Alterar verba ou pausar campanha publicada | Responsável, por ação (`ads.change`) | Sem adaptador | Gasto indevido |
| 19 | Religar o bloqueio de contas protegidas (0008) | Dono | Desligado por decisão anterior | Vendedor altera conta sob gestão |
| 20 | Dados comerciais da Ageu (preços, custos, prazos, margem, política) | Responsável fornece | Não informados | Proposta com valor inventado |
| 21 | Rollback destrutivo (remover tabela, coluna ou dado) | Responsável, com backup verificado | Nenhum SQL pronto | Perda de dados |
| 22 | Publicar páginas públicas e material criativo | Responsável | Não feito | Material não revisado em público |

## 6. Decisões em aberto e limitações

Decisões em aberto (precisam de resposta do responsável):

1. **Pausa geral de automações (resolvido no código).** A pausa geral também adia os trabalhos automáticos: sequências de WhatsApp, conversões, importação de anúncios, PNCP diário, radar de eventos, coleta de sinais, pontuação e limpeza de arquivos (`src/modules/maintenance/pause.ts`, aplicado no `tick.ts`). Ações manuais (mensagem agendada por uma pessoa, coleta ou varredura pedida na tela, reprocessamento) continuam.
2. **Contas protegidas.** O prompt pede preservar o bloqueio. O dono pediu para desligar (migração 0008). Os dados e as chamadas foram mantidos. Confirmar a decisão.
3. **Migrações 0008 a 0010.** Confirmadas como aplicadas no Supabase em 25/12/2026.

Limitações conhecidas:

- Sem adaptador de API de anúncios; campanha publicada se altera no gerenciador da plataforma.
- Vídeo não conectado a provedor.
- Imagem paga exige `OPENAI_IMAGE_MODEL`, `ALLOW_LIVE_MEDIA`, aprovação e worker.
- Verificação de alegações em peças criativas é por padrões de texto.
- Atas, contratos e PCA têm código (não homologado); outras fontes de editais não são monitoradas.
- Prefixos de CNAE de parceiros não conferidos no IBGE.
- Termos "kit" e "agenda" do PNCP trazem ruído.
- Portaria de SP só dá meses para alguns feriados; datas de feiras a reconferir.
- Nenhuma fonte de sinais real foi coletada.
- Carteira, métricas, relatórios e `/hoje` carregam tabelas inteiras em memória.
- Pedido importado e também entregue pelo Radar conta duas vezes na carteira.
- Horas de operação não são registradas.
- Custo de imagem não é calculado.
- SLA fixo seg–sex 9h às 18h, sem feriados.
- `docs/anuncios.md` e `docs/integracoes.md` têm trechos desatualizados.
- `docs/operacao.md` descreve reivindicação de 10 jobs por ciclo; o código reivindica um por vez, até 25 por ciclo.
- Reativação não tem jobs próprios; os passos são as sequências de WhatsApp.
- Sem envio de e-mail no sistema.
- Sem monitoramento externo, alertas ou endpoint de saúde.
- Worker na VPS: `--env-file=.env.local` com `.env*` fora da imagem (ver `OPERACAO.md`, seção 2.1). Não verificado.

## 7. Riscos corrigidos na auditoria de 25/12/2026

1. Radar IA: qualquer papel comercial disparava agente de venda pela conversa. Corrigido: só gestão (`331a811`).
2. Autoria de aprovação de peça criativa e de verificação de edital podia ser forjada pela API. Corrigido: migração 0019 (`331a811`).

## 8. Dados de produção

A operação Ageu Brindes tem dados reais. Não tratar nenhum registro dela como teste, nem apagar, editar ou enviar algo a partir de um teste.
