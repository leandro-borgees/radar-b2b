# Ativação — lista única do dono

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
| 1 | Backup e restauração em projeto isolado (Supabase) | proteger dados | restore com RPO/RTO (N2) | risco de perda | — |
| 2 | Staging + variáveis de Preview, flags `false` | homologar | login e RLS (N2) | sem homologação | — |
| 3 | Auth: senha vazada, Site URL, redirects, SMTP; `CRON_SECRET`; **preservar `APP_ENCRYPTION_KEY`** | login, cron, tokens | recuperar senha; `/configuracoes/saude` (N4) | acesso frágil | — |
| 4 | Decidir: aplicar 0060–0063 e publicar ([BACKUP_RESTORE](BACKUP_RESTORE.md)) | usar o que foi feito | smoke H4-24 (N4) | produção fica na 3.7 | 1, 2 |
| 5 | Depois de publicar, aprovar experimentos em rascunho | poder iniciar | iniciar um (N2) | não iniciam | 4 |
| 6 | Depois da 0063, revisar imagens/vídeos aprovados ou agendados | liberar publicação | conferir uma peça (N2) | ficam retidas | 4 |
| 7 | Catálogo, custos, frete, margem, meta, ICP, regiões, calendário | cotação e score | rascunho de cotação (N2) | sem cotação | — |
| 8 | Instalar/publicar Skills; instalar e revisar processos (`/skills`, `/processos`) | delegação | execução de teste sem efeito (N2) | nada delegado | 4 |
| 9 | Ligar um agente por vez em sugestão (`/comando`); testar pausa | operação | H05 (N2) | agentes parados | 7 |
| 10 | Chaves de IA com teto; fontes; amostra de 30–50 empresas | pesquisa e precisão | H4-03/04 (N3) | cadastro manual | 2 |
| 11 | Domínio/Resend, Meta/WhatsApp, destino próprio; destinatários de alerta | mensagens e alertas | envio a si mesmo (N3) | simulado | 2 |
| 12 | Publicar landing pages (`/site`) e ligar webchat | inbound | lead próprio (N3) | sem captação | 4, 7 |
| 13 | Proposta automática (`/atendimento/webchat`) | envio de proposta | proposta a número próprio (N3) | envio manual | 7, 11 |
| 14 | App Meta (permissões), redirect `/api/oauth/social/callback`, Página própria | publicar por API | postagem de teste (N3) | exportar e publicar à mão | 4 |
| 15 | Perfil da Empresa no Google com acesso à API | avaliações | ler e responder em teste (N3) | manual/CSV | 4 |
| 16 | Conta Google de teste; aceitar que `gmail.compose` permite enviar | rascunho e agenda | rascunho sem envio (N3) | copiar à mão | 4 |
| 17 | Contas Google/Meta Ads, objeto pausado, teto | anúncios | leitura e pausa (N3) | só manual | 2 |
| 18 | Prazos de expurgo (`/configuracoes/privacidade`), após revisão jurídica | LGPD | prévia (N2) | nada é apagado | 1 |
| 19 | Cron por minuto ou worker; conferir e-mail do monitor | automação | heartbeat e alerta (N4) | nada automático | 3 |

## Decisões do dono
Aplicar migrations sem staging ou não; mês do pedido reaberto; associação de empresa pelo nome digitado; carteira protegida; WhatsApp manual durante a pausa; prazos de expurgo; política de proposta e limites de margem.
