# Integrações — Radar 2.2

Base: [INTEGRACOES 2.1](../radar-2.1/INTEGRACOES.md); abaixo, o estado atual e o que mudou. **Nenhuma foi homologada.** Versões são as fixadas no código; limites, preços e termos do provedor não foram reconferidos nesta sessão: conferir na documentação oficial antes de ligar.

| Integração | Versão no código | Auth | Trava | Webhook / rota | Sem configuração | Modo de teste | Estado real |
|---|---|---|---|---|---|---|---|
| Supabase | supabase-js 2 | chaves publishable e service role | — | — | app não sobe | CI com valores fictícios; `tests/ui` falso | produção com migrações até 0021 (2.1) |
| Anthropic e busca web | `web_search_20260318` | `ANTHROPIC_API_KEY` | cotas e teto de tokens | — | OpenAI ou regras; busca sem resultado | dublê | não chamada |
| OpenAI (texto, imagem) | modelo por variável | `OPENAI_API_KEY` | `ALLOW_LIVE_MEDIA` + aprovação (imagem) | — | desligada | dublê | não chamada |
| Resend | API atual do adapter | `RESEND_API_KEY` | `ALLOW_LIVE_SEND`, https, `APP_ENCRYPTION_KEY`, modo | `/api/webhooks/email` (Svix) | simulado | provedor imitado | não chamada |
| WhatsApp Cloud API | v27.0 | token cifrado, app Meta | `ALLOW_LIVE_SEND` | `/api/webhooks/whatsapp` | simulado | dublê | não chamada |
| Google Ads | v26 | OAuth + developer token | `ALLOW_LIVE_ADS`, autorização | `/api/oauth/google/callback` | bloqueado | dublê | não chamada |
| Meta Ads, CAPI, Lead Ads | v27.0 | OAuth | `ALLOW_LIVE_ADS`, `_CONVERSIONS` | `/api/webhooks/meta-leads` | bloqueado | dublê | não chamada |
| Runway | `gen4.5` | `RUNWAYML_API_SECRET` | `ALLOW_LIVE_MEDIA`, aprovação, bucket | polling | desligado | dublê | não chamada |
| PNCP | endpoints públicos | nenhuma | agente `tenders` | — | não roda | respostas imitadas | execução do 2.2 não conferida |

## Novo no 2.2
| Recurso | Como funciona | Limites (no código) |
|---|---|---|
| Cota de pesquisa | vaga reservada em `agent_memory` antes da API; sem `research_runs` bloqueia | 20/dia e 300/mês por operação (`RESEARCH_*`) |
| Alertas ao operador | Resend; usa o remetente de `/configuracoes/email`; um e-mail agrupado por destinatário | até 5 destinatários; dedupe de 24 h; intervalo 15–1440 min (240); silêncio 20h–8h |
| Webchat | `POST /api/public/webchat`; IA opcional | sessão 24 h; 40 mensagens; 8/min; 5 conversas novas/h por IP; 100/h e 1.000 mensagens/dia por operação |
| Proposta automática | tarefa do agente de atendimento; envia pelo WhatsApp | janela 9h–18h; link até 15 dias; uma vez por versão |
| Limite de e-mail e WhatsApp | vaga reservada em `webhook_events` antes do envio | limite da operação |

Sem integração: provedor de prospecção fria, provedor B2B de contatos, push web, monitor externo.
