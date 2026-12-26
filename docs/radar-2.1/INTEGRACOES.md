# Integrações — Radar 2.1

Nenhuma foi homologada com o código do 2.1. Sem chave ou trava, o sistema não chama o provedor (mostra o estado ou simula). Versões e termos: conferir de novo antes de ligar.

| Integração | Uso | Liga com | Sem isso | Código |
|---|---|---|---|---|
| Supabase | banco, Auth, Storage | 3 variáveis | app não sobe | `lib/supabase` |
| Anthropic | IA (Sonnet 5.6, Haiku 5.5; Opus ignorado) | `ANTHROPIC_API_KEY` | OpenAI ou regras | `modules/ai` |
| Anthropic `web_search_20260318` | pesquisa e parceiros novos; US$ 10/mil buscas + tokens | mesma chave | sem resultado; não há outro provedor de busca | `intel/web-search.ts` |
| OpenAI | alternativa de texto; imagem | `OPENAI_API_KEY` + modelo | — | `modules/ai`, `studio` |
| Resend | e-mail e retorno (`/api/webhooks/email`, assinatura Svix); descadastro `/api/public/unsubscribe` | chave, `ALLOW_LIVE_SEND`, URL https, `APP_ENCRYPTION_KEY`, modo na operação | simulado. **Proíbe prospecção fria** | `cadence/{provider,send}.ts` |
| WhatsApp Cloud API | mensagens e webhook | app Meta, conexão, `ALLOW_LIVE_SEND` | simulado | `modules/whatsapp` |
| Google Ads / Data Manager | publicar pausada, métricas, pausa/reativação/verba, conversões | OAuth, developer token, autorização, `ALLOW_LIVE_ADS`/`_CONVERSIONS` | bloqueado | `modules/ads` |
| Meta Marketing / CAPI / Lead Ads | idem, Instagram | app Meta, mesmas travas | bloqueado | `modules/ads`, `/api/webhooks/meta-leads` |
| Runway | vídeo (`gen4.5`, 5/8/10 s), por polling | chave, `VIDEO_PROVIDER`, `ALLOW_LIVE_MEDIA`, aprovação, bucket com `video/mp4` | desligado | `studio/video.ts` |
| PNCP | editais, PCA, atas, contratos (somente leitura; PCA só de órgãos já acompanhados) | agente `tenders` | não roda | `tenders/`, `signals/pncp*` |
| Sites públicos / feiras | coleta e contatos | fonte cadastrada e permitida | — | `intel`, `radar`, `contacts` |

Sem integração: provedor de contatos pago, webchat, Google Business Profile, SEO, marketplaces, LinkedIn (tarefa manual).
