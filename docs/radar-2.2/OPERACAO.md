# Operação — Radar 2.2

Publicação, rollback e reivindicação de jobs: [OPERACAO 2.0](../radar-2.0/OPERACAO.md). Aqui, o dia a dia com o que o 2.1/2.2 acrescentam. Os itens do 2.2 só valem depois de publicado.

## Rotina diária
1. `/hoje` e `/comando`: itens "precisa de você", aprovações, falhas, custo.
2. `/configuracoes/saude`: heartbeat, fila, integrações.
3. `/atendimento` e `/atendimento/webchat`: conversas que pedem pessoa.
4. `/sinais` e `/sinais/fontes`: revisar sinais, alertas de cancelamento e fontes sugeridas.
5. Semanal: `/resultados` (estratégia, experimentos), `/marketing`, `/concorrencia`. Mensal: `/configuracoes/privacidade`.

## Cron e worker
`vercel.json` chama `/api/cron` a cada minuto (exige `CRON_SECRET` e plano que permita). Alternativa: `npm run worker`. Use um só. Cada ciclo agenda, executa até 25 jobs (um por vez), registra heartbeat, gera alertas internos e envia e-mails de alerta. Falha de job: nova tentativa com espera crescente; esgotadas as tentativas, fica `failed`.

## Agentes
Nascem desligados. Ligar um por vez em sugestão. Uma vez por semana a pesquisa diária procura fontes novas em vez de empresas (mesma cota). Proposta automática exige três coisas: opção em `/atendimento/webchat`, agente de atendimento ligado em execução e sem pausa.

## Alertas
`/configuracoes/email`: ligar, destinatários, categorias, intervalo e silêncio. Exige `RESEND_API_KEY`, `ALLOW_LIVE_SEND=true`, URL https e remetente preenchido. Sem isso, só a central interna. Para detectar queda total, apontar um monitor externo para `/api/health` (503 = fora).

## Pausa e parada
| Quero parar | Como |
|---|---|
| Automações de uma operação | pausa geral em `/comando`. **WhatsApp agendado à mão ainda sai**: cancele-o antes |
| Todo envio real | `ALLOW_LIVE_SEND=false` e novo deploy |
| Anúncios, conversões, mídia | `ALLOW_LIVE_ADS`, `_CONVERSIONS`, `_MEDIA` = `false`; revogar autorizações |
| Webchat, alertas, proposta automática | desligar na tela de cada um |

## Incidentes
1. Pausar e desligar a trava do canal.
2. Envio "incerto" (ou WhatsApp em `queued` sem confirmação): conferir no provedor antes de qualquer reenvio.
3. Limite atingido: esperar a janela; não apagar reservas.
4. Worker parado: conferir cron/processo e `CRON_SECRET`; jobs ficam na fila.
5. Deploy ruim: voltar ao deploy anterior na Vercel (sem desfazer migração).
6. Retomar: liberar a pausa; jobs adiados voltam em até 15 min.

## Custos
IA: teto mensal (`OPENAI_MONTHLY_TOKEN_LIMIT` ou `/configuracoes/radar`) e diário em `/comando`. Pesquisa: cotas `RESEARCH_*` e custo registrado por consulta. Mídia: limites diários `STUDIO_*`. Anúncios: verba e teto mensal em `/anuncios/autorizacoes`. Preços dos provedores: conferir no painel de cada um.
