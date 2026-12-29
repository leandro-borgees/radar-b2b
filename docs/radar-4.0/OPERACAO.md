# Operação do gestor único

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

> Os passos de rotina com `/comando`, `/atendimento`, `/resultados`, `/processos`, `/configuracoes/qualidade` e `/anuncios/autorizacoes` não se aplicam mais; ver a tabela abaixo.

Base de rotina, pausa e incidentes: [OPERACAO 2.2](../radar-2.2/OPERACAO.md). Diferenças abaixo valem só depois de publicar esta branch.

## Rotina
| Quando | Onde |
|---|---|
| Diária | `/hoje`, `/configuracoes/saude` |
| Semanal | `/relatorios`, campanhas externas em `/anuncios` |
| Mensal | pedidos válidos, faturado/recebido/margem, `/configuracoes/privacidade` |

## Parar
| Quero parar | Como |
|---|---|
| Automações de uma operação | sem tela de pausa geral (era `setPause` em `/comando`); decisão do dono foi restaurar só a parada de emergência, abaixo. **WhatsApp agendado à mão ainda sai** |
| Efeitos externos por canal (inclui WhatsApp agendado) | a parada de emergência (tabela `emergency_stops`) é ligada e retomada no cartão "Pausa de emergência" em `/configuracoes/saude`, só para o proprietário. Publicação social e resposta a avaliação caem no canal de integrações |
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
