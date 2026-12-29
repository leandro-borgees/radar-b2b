# Ativação — lista única do dono

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

> Os passos com `/skills`, `/processos`, `/comando`, `/site`, `/atendimento` e `/estudio` não se aplicam mais. Ativação só vale para o que continua no menu.

Substitui a [lista 2.2](../radar-2.2/ATIVACAO.md) como lista de trabalho; o passo a passo de cada painel continua lá e no [2.1](../radar-2.1/ATIVACAO_AGEU.md). Segredos só no painel. Custos não verificados. Contas e variáveis já cadastradas **não foram conferidas**.

## Estado por canal
| Canal | Estado nesta iniciativa | Flag |
|---|---|---|
| E-mail, WhatsApp, alertas | não ativado; não homologado | `ALLOW_LIVE_SEND` |
| Anúncios, conversões | não ativado | `ALLOW_LIVE_ADS`, `_CONVERSIONS` |
| Mídia paga | não ativado | `ALLOW_LIVE_MEDIA` |
| Publicação social | código novo, OFF | `ALLOW_LIVE_SOCIAL` |
| Resposta a avaliações | código novo, OFF | `ALLOW_LIVE_REVIEW_REPLIES` |
| Gmail/Agenda (escrita) | código novo, OFF | `ALLOW_LIVE_GOOGLE_WRITES` |

(Variáveis de produção não foram lidas; "não ativado" significa que nada foi ligado aqui.)

## Ações
"Teste" é o mínimo para considerar feito; nenhum foi executado.

| # | Ação (onde) | Para quê | Teste (nível) | Se ficar OFF | Depende |
|---|---|---|---|---|---|
| 1 | Staging + variáveis de Preview, flags `false` | homologar | login e RLS (N2) | sem homologação | — |
| 2 | Auth: senha vazada, Site URL, redirects, SMTP; `CRON_SECRET`; **preservar `APP_ENCRYPTION_KEY`** | login, cron, tokens | recuperar senha; `/configuracoes/saude` (N4) | acesso frágil | — |
| 3 | Decidir: aplicar 0060–0063 e publicar ([MIGRACOES](MIGRACOES.md)) | usar o que foi feito | smoke H4-24 (N4) | produção fica na 3.7 | 1 |
| 4 | Depois de publicar, aprovar experimentos em rascunho | poder iniciar | iniciar um (N2) | não iniciam | 3 |
| 5 | Depois da 0063, revisar imagens/vídeos aprovados ou agendados | liberar publicação | conferir uma peça (N2) | ficam retidas | 3 |
| 6 | Catálogo, custos, frete, margem, meta, ICP, regiões, calendário | cotação e score | rascunho de cotação (N2) | sem cotação | — |
| 7 | Instalar/publicar Skills; instalar e revisar processos (`/skills`, `/processos`) | delegação | execução de teste sem efeito (N2) | nada delegado | 3 |
| 8 | Ligar um agente por vez em sugestão (`/comando`); testar pausa | operação | H05 (N2) | agentes parados | 6 |
| 9 | Chaves de IA com teto; fontes; amostra de 30–50 empresas | pesquisa e precisão | H4-03/04 (N3) | cadastro manual | 1 |
| 10 | Domínio/Resend, Meta/WhatsApp, destino próprio; destinatários de alerta | mensagens e alertas | envio a si mesmo (N3) | simulado | 1 |
| 11 | Publicar landing pages (`/site`) e ligar webchat | inbound | lead próprio (N3) | sem captação | 3, 6 |
| 12 | Proposta automática (`/atendimento/webchat`) | envio de proposta | proposta a número próprio (N3) | envio manual | 6, 10 |
| 13 | App Meta (permissões), redirect `/api/oauth/social/callback`, Página própria | publicar por API | postagem de teste (N3) | exportar e publicar à mão | 3 |
| 14 | Perfil da Empresa no Google com acesso à API | avaliações | ler e responder em teste (N3) | manual/CSV | 3 |
| 15 | Conta Google de teste; aceitar que `gmail.compose` permite enviar | rascunho e agenda | rascunho sem envio (N3) | copiar à mão | 3 |
| 16 | Contas Google/Meta Ads, objeto pausado, teto | anúncios | leitura e pausa (N3) | só manual | 1 |
| 17 | Prazos de expurgo (`/configuracoes/privacidade`), após revisão jurídica | LGPD | prévia (N2) | nada é apagado | — |
| 18 | Cron por minuto ou worker; conferir e-mail do monitor | automação | heartbeat e alerta (N4) | nada automático | 2 |

## Decisões do dono
Aplicar migrations sem staging ou não; mês do pedido reaberto; associação de empresa pelo nome digitado; carteira protegida; WhatsApp manual durante a pausa; prazos de expurgo; política de proposta e limites de margem.
