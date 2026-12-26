# Ativação da Ageu — checklist

Segredos vão **direto no painel** (Vercel, Supabase ou `.env.local`), nunca em chat, e-mail ou Git. Na Vercel: projeto `radar-b2b` (confira o nome antes), Settings > Environment Variables, separando Production e Preview; refaça o deploy depois. Em VPS: `deploy/.env`. Todo `ALLOW_LIVE_*` continua `false` até o teste daquele item ser autorizado.

A publicação do `radar-2.1` é o primeiro passo para quase tudo abaixo e depende da ordem do dono.

## 1. Base: login, dados, backup, worker
- [ ] **Backup do Supabase**: conferir o que o plano inclui, gerar uma cópia e restaurar num projeto separado. Ainda não foi verificado.
- [ ] **Preview/Staging**: segundo projeto Supabase e variáveis no ambiente Preview (hoje sem variáveis; o build de Preview falha).
- [ ] Vercel: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (banco e Auth), `APP_ENCRYPTION_KEY` (a mesma de sempre; guardar em cofre de senhas), `NEXT_PUBLIC_APP_URL` (domínio https), `CRON_SECRET` (cron e detalhes de `/api/health`).
- [ ] Supabase > Authentication > URL Configuration: Site URL e `/convite/*/confirmar`, `/senha/confirmar`. SMTP próprio; testar "Esqueci a senha".
- [ ] Plano Vercel que aceite cron por minuto (ou `npm run worker`). Conferir `/configuracoes/saude`.
- [ ] Ativar a proteção contra senhas vazadas no Supabase Auth, se o plano permitir.
- [ ] Domínio próprio (opcional agora, necessário para e-mail).

## 2. Objetivos comerciais (`/configuracoes/radar`)
- [ ] Objetivos, cliente ideal, segmentos, regiões e zonas prioritárias (sem eles o ciclo não aceita sinais), ticket e margem desejados, verba mensal de mídia, capacidade diária, pesos do score.
- [ ] Prazos de produção por tipo de produto (no catálogo) e antecedência de prospecção para feiras.

## 3. Catálogo (`/catalogo`, `/kits`)
- [ ] Produtos prioritários, preço, custo, faixas por quantidade, mínimo (MOQ), prazo, fornecedor, personalização, frete, margem e fotos. Sem isso o atendimento não monta cotação. Nada é inventado.
- [ ] Nome de quem fatura as cotações.

## 4. IA (Claude Sonnet 5.6 e Haiku 5.5)
- [ ] `ANTHROPIC_API_KEY` (conta em console.anthropic.com, com limite de gasto): textos, atendimento, pesquisa web e parceiros. Deixar `ANTHROPIC_MODEL*` vazio.
- [ ] `OPENAI_MONTHLY_TOKEN_LIMIT` (vale também para Claude) ou o limite em `/configuracoes/radar`; teto diário em `/comando`.
- [ ] Teste real com uma tarefa pequena; conferir consumo e custo.

## 5. Pesquisa, fontes e PNCP
- [ ] Confirmar que a ferramenta de busca web está habilitada na conta Anthropic. `RESEARCH_DAILY_LIMIT` (padrão 20) e `RESEARCH_MAX_SEARCHES` (padrão 4).
- [ ] Primeira consulta real em `/sinais/pesquisas`; revisar os sinais.
- [ ] Fontes em `/sinais/fontes` e datas em `/calendario`. Só coletar de quem permite (`docs/fontes-de-eventos.md`).
- [ ] PNCP: ligar o agente Compras públicas e cadastrar os termos em `/licitacoes`. Não exige chave.

## 6. Enriquecimento e primeira prospecção
- [ ] Autorizar uma amostra de 30–50 empresas; conferir contatos à mão e anotar acertos, erros e duplicatas.
- [ ] Conferir score e fila em `/vendas`.

## 7. E-mail e WhatsApp
- [ ] **E-mail**: conta Resend, domínio verificado com SPF, DKIM e DMARC; `RESEND_API_KEY`; webhook para `https://<domínio>/api/webhooks/email` (entregue, devolvido, reclamação, falha, recebido) e `RESEND_WEBHOOK_SECRET`. Em `/configuracoes/email`: remetente, resposta, rodapé com razão social e endereço, limite diário, horário, feriados; modo `manual` antes de `auto`.
- [ ] **Atenção:** os termos do Resend proíbem prospecção fria. O sistema só envia por ele com relação prévia (lead recebido, proposta, recompra). Prospecção fria: enviar do seu próprio e-mail e registrar como feito, ou escolher outro provedor.
- [ ] Liberar envio real: `ALLOW_LIVE_SEND=true` (vale para e-mail **e** WhatsApp).
- [ ] **WhatsApp**: conta Meta Business verificada, número, app com WhatsApp Cloud API; `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` (texto que você cria); webhook `https://<domínio>/api/webhooks/whatsapp`; conectar em `/whatsapp/conexao`; templates aprovados; registro de opt-in dos contatos.

## 8. Site, formulários, leads e cotação
- [ ] Criar e publicar em `/site` as páginas por intenção (corporativos SP, feiras, squeezes, garrafas, ecobags, kits), com produtos e fotos reais.
- [ ] Revisar o aviso de uso dos dados; enviar um pedido de teste e acompanhar até a proposta.

## 9. Anúncios e atribuição (`/anuncios`)
- [ ] Google: projeto Google Cloud, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_ADS_DEVELOPER_TOKEN`, redirect `https://<domínio>/api/oauth/google/callback`; conectar a conta.
- [ ] Meta: `META_APP_ID`, `META_APP_SECRET`, redirect `/api/oauth/meta/callback`; Lead Ads em `/api/webhooks/meta-leads` com `META_LEADS_VERIFY_TOKEN` (texto que você cria). Google Lead Form: URL e chave mostradas na conexão.
- [ ] Autorização de verba em `/anuncios/autorizacoes` (conta, campanha, ações, teto, mudanças por dia, validade).
- [ ] Só com autorização: `ALLOW_LIVE_ADS=true` (campanhas nascem pausadas) e `ALLOW_LIVE_CONVERSIONS=true`.

## 10. Estúdio, parceiros e retenção
- [ ] Imagem: `OPENAI_API_KEY`, `OPENAI_IMAGE_MODEL`, `STUDIO_IMAGE_DAILY_LIMIT`, `ALLOW_LIVE_MEDIA=true`.
- [ ] Vídeo: conta Runway com créditos; `VIDEO_PROVIDER=runway`, `RUNWAYML_API_SECRET`, `STUDIO_VIDEO_DAILY_LIMIT`. No Supabase > Storage > `private-files`, permitir `video/mp4` (nenhuma migração faz isso) e conferir o limite de tamanho (hoje 25 MB).
- [ ] Fotos, logo e direitos de uso. Regras de comissão dos parceiros. Histórico de pedidos para recompra.

## 11. Agentes e pausa (`/agentes`, `/comando`)
- [ ] Testar a **pausa geral** primeiro.
- [ ] Ligar um agente por vez em sugestão (`suggest`); ordem sugerida: Diretor, Mercado, Pesquisa, Enriquecimento, Qualidade, Prospecção, Atendimento e depois os demais. Dar execução só depois de revisar os registros.
- [ ] Resposta automática ao cliente: política em `/atendimento`, agente em execução e `ALLOW_LIVE_SEND`.

## 12. Primeira execução
- [ ] Rodar um ciclo em `/comando`, conferir plano, custo, falhas e itens "precisa de você"; registrar resultado em `HOMOLOGACAO.md`.
