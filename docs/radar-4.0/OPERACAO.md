# Operação do gestor único

Base de rotina, pausa e incidentes: [OPERACAO 2.2](../radar-2.2/OPERACAO.md). Diferenças abaixo valem só depois de publicar esta branch.

## Rotina
| Quando | Onde |
|---|---|
| Diária | `/hoje`, `/comando` (aprovações, riscos), `/atendimento`, `/configuracoes/saude` |
| Diária (novo) | revisar imagens/vídeos pendentes na peça; achados de pós-execução em `/configuracoes/qualidade`; envios incertos |
| Semanal | `/resultados`, `/processos` (retorno), campanhas externas em `/anuncios` |
| Mensal | pedidos válidos, faturado/recebido/margem, `/configuracoes/privacidade` |

## Parar
| Quero parar | Como |
|---|---|
| Automações de uma operação | pausa geral em `/comando`. **WhatsApp agendado à mão ainda sai** |
| Efeitos externos por canal (inclui WhatsApp agendado) | parada de emergência em `/comando`; publicação social e resposta a avaliação caem no canal de integrações |
| Publicação, respostas, escrita Google | `ALLOW_LIVE_SOCIAL`, `_REVIEW_REPLIES`, `_GOOGLE_WRITES` = `false` e novo deploy; revogar autorização na tela |
| Demais canais | `ALLOW_LIVE_SEND`, `_ADS`, `_CONVERSIONS`, `_MEDIA` |

## Incidentes
| Sinal | Ação |
|---|---|
| Entrega "incerta" (publicação, resposta, rascunho, evento) | **conferir manualmente no provedor** antes de repetir |
| Jobs adiados com aviso de emergência ilegível | corrigir o banco (tabela de emergência); não forçar |
| Worker parado | cron/processo e `CRON_SECRET`; jobs ficam na fila |
| Problema de concorrência | `WORKER_CONCURRENCY=1` volta ao modo em série |
| Deploy ruim | voltar ao deploy anterior |

Monitor: `.github/workflows/monitor.yml` consulta `/api/health` a cada 15 min; só falha se não houver HTTP 200; `degraded` é apenas aviso. Recebimento do alerta: NÃO TESTADO.
