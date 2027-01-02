# Integrações — 4.0

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

Nenhuma homologada; nenhum provedor chamado nesta iniciativa; contas e escopos concedidos **não conferidos**. Base e limites anteriores: [INTEGRACOES 2.2](../radar-2.2/INTEGRACOES.md) e [2.1](../radar-2.1/INTEGRACOES.md). Versões e termos dos provedores não foram reconferidos.

| Integração | Escopos / acesso | Trava | Rota | Migração | Limites no código | Estado |
|---|---|---|---|---|---|---|
| Facebook/Instagram (publicação) | `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, `instagram_content_publish` | `ALLOW_LIVE_SOCIAL` + autorização por postagem | `/api/oauth/social`, `/callback` | 0060 | imagem (JPEG no Instagram); vídeo, carrossel e LinkedIn manuais | BLOQUEADO EXTERNO |
| Avaliações Google | `business.manage` (único escopo da API) | `ALLOW_LIVE_REVIEW_REPLIES` + autorização por resposta | `/api/oauth/connectors` | 0060 | não detecta avaliação apagada; resposta pode ficar em moderação | BLOQUEADO EXTERNO |
| Gmail (rascunho) | `gmail.compose` — **tecnicamente permite enviar**; o Radar só cria/edita rascunho | `ALLOW_LIVE_GOOGLE_WRITES` + aprovação | idem | 0062 | até 10 destinatários; sem anexos | BLOQUEADO EXTERNO |
| Agenda (eventos) | `calendar.events.owned`, `calendar.calendarlist.readonly` | idem | idem | 0062 | agendas próprias; até 20 participantes | BLOQUEADO EXTERNO |
| Gmail/Drive/Agenda (leitura) | conexões separadas, somente leitura | — | idem | 0039 | — | BLOQUEADO EXTERNO |
| Campanhas externas Ads | conexão de anúncios já existente | somente leitura | — | 0062 | 1000 Google; 5 páginas de 200 na Meta | BLOQUEADO EXTERNO |
| Anthropic, OpenAI, Runway, Resend, WhatsApp, Google/Meta Ads, PNCP | como na 2.2 | `ALLOW_LIVE_SEND`, `_ADS`, `_CONVERSIONS`, `_MEDIA`, cotas | como na 2.2 | — | — | não homologadas |
| Transcrição (OpenAI `/v1/audio/transcriptions`) | `OPENAI_API_KEY` + `OPENAI_TRANSCRIBE_MODEL` | sem os dois, não configurada | — | 0039 | estimativa via `TRANSCRIBE_COST_CENTS_PER_MINUTE` | BLOQUEADO EXTERNO |

Sem integração: provedor B2B de contatos, prospecção fria, push web, publicação no LinkedIn.
Todas as flags são desligadas por padrão. Onde configurar: [ATIVACAO](ATIVACAO.md).
