# Ativação — o que o dono precisa fazer (lista única)

Substitui, como lista de trabalho, o [checklist do 2.1](../radar-2.1/ATIVACAO_AGEU.md), que segue válido para o passo a passo de cada painel. A tela `/configuracoes/provedores` (no 2.2) mostra a situação de cada provedor, os nomes das variáveis que faltam e, para Anthropic, OpenAI, Resend e Runway, um teste só de leitura. Segredos vão direto no painel (Vercel, Supabase ou `.env.local`), nunca no chat ou no Git. **Conectado e testado hoje:** só o Supabase de produção (2.1); nenhum fluxo homologado. Variáveis já cadastradas na Vercel não foram conferidas nesta sessão. Nada aqui tem prazo técnico imposto, salvo a ordem das dependências. Custos não foram verificados.

| # | O que fazer (onde / variáveis) | Para quê | Teste | Autorização | Se ficar desligado | Depende |
|---|---|---|---|---|---|---|
| 1 | Verificar plano de backup, gerar cópia e restaurar em projeto separado (Supabase) | não perder dados | `BACKUP_RESTORE.md` | sim | risco de perda | — |
| 2 | Segundo Supabase e variáveis de Preview (Vercel > Preview), dados fictícios, travas `false` | staging | build e login no Preview | — | sem E2E | — |
| 3 | Decidir: WhatsApp agendado à mão deve parar na pausa geral? | segurança | — | decisão | continua saindo | — |
| 4 | Autorizar publicar o `radar-2.2` em `main` | levar o 2.2 à produção | smoke H28 | sim | 2.2 só local | 1, 2 |
| 5 | Pedir a migração `0025` | vídeo no bucket | upload de MP4 | sim | sem vídeo | 1 |
| 6 | Supabase Auth: Site URL, redirects, SMTP, senha vazada; conferir `NEXT_PUBLIC_*`, `SUPABASE_SERVICE_ROLE_KEY`, `APP_ENCRYPTION_KEY` (preservar), `CRON_SECRET` | login e cron | esqueci a senha; `/configuracoes/saude` | — | acesso frágil | — |
| 7 | Plano Vercel com cron por minuto, ou `npm run worker`; monitor externo em `/api/health` | automação | heartbeat | — | nada automático | — |
| 8 | Objetivos, ICP, regiões, ticket, margem (`/configuracoes/radar`); catálogo com preço, custo, MOQ, prazo, fotos (`/catalogo`, `/kits`) | score e cotação | rascunho de cotação | — | sem cotação | — |
| 9 | `ANTHROPIC_API_KEY` com limite de gasto e busca web habilitada; opcionais `RESEARCH_DAILY_LIMIT`, `_MONTHLY_LIMIT`, `_MAX_SEARCHES` | IA e pesquisa | uma consulta em `/sinais/pesquisas` | gasto | regras simples, sem pesquisa | — |
| 10 | Aprovar fontes (`/sinais/fontes`), termos do PNCP (`/licitacoes`) | descoberta | sinal no CRM | — | só cadastro manual | 9 |
| 11 | Amostra de 30–50 empresas para conferir à mão | medir precisão | H07 | sim | precisão desconhecida | 9 |
| 12 | Domínio com SPF/DKIM/DMARC; `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`; remetente em `/configuracoes/email`; destinatários de alerta | e-mail e alertas | envio a caixa própria | sim | simulado, sem alerta por e-mail | 4 |
| 13 | Meta Business, número, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, webhook, templates, opt-in | WhatsApp e proposta | mensagem a número próprio | sim | simulado | 4 |
| 14 | `ALLOW_LIVE_SEND=true` (vale para e-mail, WhatsApp e alertas) | envio real | 12 e 13 | sim | nada sai | 12, 13 |
| 15 | Publicar landing pages (`/site`) e ligar webchat (`/atendimento/webchat`) | inbound | lead de teste | sim | sem captação no site | 4, 8 |
| 16 | Ligar proposta automática (`/atendimento/webchat`) | envio de proposta | proposta a número próprio | sim | envio manual | 13, 8 |
| 17 | Google: `GOOGLE_OAUTH_CLIENT_ID`, `_SECRET`, `GOOGLE_ADS_DEVELOPER_TOKEN`; Meta: `META_APP_ID`, `_SECRET`, `META_LEADS_VERIFY_TOKEN` | anúncios e leads | leitura de campanha | — | sem anúncios | 4 |
| 18 | Autorização de verba com teto mensal (`/anuncios/autorizacoes`); `ALLOW_LIVE_ADS`, `_CONVERSIONS` | mudar campanha | campanha de teste | sim, por gasto | só leitura | 17 |
| 19 | `OPENAI_API_KEY`, `OPENAI_IMAGE_MODEL`; `VIDEO_PROVIDER=runway`, `RUNWAYML_API_SECRET`; `ALLOW_LIVE_MEDIA` | imagem e vídeo | uma peça | gasto | sem mídia | 5 |
| 20 | Prazos de expurgo (`/configuracoes/privacidade`), após revisão jurídica | LGPD | prévia antes de aprovar | sim | nada é apagado | 1 |
| 21 | Histórico de pedidos, regras de comissão, concorrentes e observações | retenção, parceiros, concorrência | telas respectivas | — | sem sugestões | — |
| 22 | Testar pausa geral; ligar um agente por vez em sugestão; rodar um ciclo em `/comando` | operação | H05 | sim, para execução | agentes parados | 8, 9 |
| 23 | Opcional: escolher provedor de prospecção fria (Resend não permite) e provedor B2B de contatos | alcance | — | contrato | prospecção manual | — |
