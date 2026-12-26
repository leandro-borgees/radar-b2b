# Integrações: conferência da documentação oficial (20/12/2026)

> **Atualização 26/12/2026:** documento histórico, com trechos superados. As migrações vão até a 0021. Ver `radar-2.1/INTEGRACOES.md`.

Levantado por três subagentes de leitura web. É um resumo do que eles relataram; itens "não confirmado" precisam de nova leitura antes de virar código.

## Alvo Supabase (conferido por leitura)

- Organização: Saas. Projeto: **Radar B2B**, ref `yodayfgscugxkakkmvcp`, região us-east-2.
- Estado antes da implementação: sem migrações, schema `public` vazio, sem usuários e sem buckets. Depois: migrações 0001 a 0006 aplicadas.

## Google Ads API

- Versão principal v26 (v26.3 listada como mais recente). v26 encerra em novembro/2027.
- Segundo a página de níveis de acesso, o developer token foi descontinuado em 09/09/2026; o acesso é por projeto Google Cloud (Test, Explorer, Basic, Standard). Explorer: 2.880 operações/dia em produção; Basic: 15.000 e exige verificação de marca.
- Não confirmado: criação de campanha de Busca, grupos, palavras-chave, negativas, anúncios, `validate_only`, escopo OAuth.
- Fontes: developers.google.com/google-ads/api/docs/{release-notes, sunset-dates, api-policy/access-levels}

## Google Data Manager API

- Ingestão de eventos (`IngestEvents`) com destino Google Ads e ação de conversão do tipo `UPLOAD_CLICKS`.
- Identificadores: gclid, gbraid ou wbraid, ou dados do usuário com SHA-256. `transactionId` deduplica. Há `validateOnly`.
- Não confirmado: versão e disponibilidade geral, nomes de eventos de lead qualificado/convertido, janela de envio, escopo, limites, consulta de status.
- Fonte: developers.google.com/data-manager/api/devguides/events

## Meta Marketing API

- Graph v27.0. Permissões `ads_management` e `ads_read`; contas de terceiros exigem App Review.
- Só Instagram: `publisher_platforms: ["instagram"]` e `instagram_positions: ["stream","story","reels"]`. Conferir `effective_publisher_platforms` e `effective_instagram_positions` após publicar.
- **Conflito na documentação:** uma nota diz que `publisher_platforms`, se informado, precisa incluir facebook; exemplos usam só instagram. Testar com chamada de validação antes de depender disso.
- `placement_soft_opt_out` pode liberar até 5% da verba em posições excluídas: não ativar e conferir o valor.
- Não confirmado: anúncio de clique para WhatsApp restrito ao Instagram.
- Fonte: developers.facebook.com/documentation/ads-commerce/marketing-api/

## Meta Conversions API

- `event_time` até 7 dias no passado. `event_id` para dedupe; em mensagens comerciais a Meta não deduplica.
- WhatsApp: `action_source: business_messaging`, `ctwa_clid`, eventos `QualifiedLead` e `Purchase`.
- O fluxo de estágios de CRM documentado vale só para formulários instantâneos.
- Fonte: developers.facebook.com/documentation/ads-commerce/conversions-api/

## WhatsApp Cloud API

- Exemplos usam v27.0. Permissões `whatsapp_business_management` e `whatsapp_business_messaging`.
- Webhook: `hub.challenge`; assinatura `X-Hub-Signature-256` (HMAC-SHA256 do corpo bruto). Reentregas por até 7 dias: deduplicar.
- Status: sent, delivered, read, played, failed. Janela de atendimento de 24h; fora dela, só modelo aprovado. Categorias: marketing, utilidade, autenticação.
- Cobrança por mensagem; desde 01/10/2026 há cobrança de serviço acima da franquia mensal.
- Não confirmado: Embedded Signup passo a passo, campos do objeto `referral`, regras detalhadas de opt-in, limites de envio, página de política.
- Fonte: developers.facebook.com/documentation/business-messaging/whatsapp/
