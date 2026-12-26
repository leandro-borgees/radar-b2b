# Radar 2.2 — execução

## Baseline
`radar-2.1` / `main` em 67cbfa8 (26/12/2026): typecheck, lint, 723 testes (1 pulado, 1 `todo`) e build passando. O 2.1 está em `main`/produção. Branch de trabalho: `radar-2.2` (local, sem push).

## Regras
- Sem Opus nem advisor; no máximo dois subagentes.
- Migração nova fica só como arquivo, evitada quando possível; aplicar apenas a pedido do dono.
- Sem publicar em `main`, gastar ou enviar sem autorização do dono para esta versão.

## Ondas
| Onda | Frentes | Commits | Estado |
|---|---|---|---|
| 0 | plano | a31e5aa | feito; a matriz foi escrita no fim |
| 1 | cota de pesquisa (§05) | f6cad3b | código e teste local |
| 1 | cota de e-mail e WhatsApp (§08) | 0cfe934 | código e teste local |
| 1 | fontes sugeridas e reconsulta (§05) | 8fb265a | código e teste local |
| 1 | alertas por e-mail (§07), CI (§18) | 62061cc, 6c83024 | código e teste local; CI nunca rodou no GitHub |
| 2 | webchat e proposta validada (§09) | fe9b491 | código e teste local; desligados |
| 3 | anúncios, atribuição, estúdio (§10, §11) | 497e504, b590ec2 | código e teste local; 0025 não aplicada |
| 4 | aprendizado, simulador, concorrência, dedupe (§12, §13) | 25ada23 | código e teste local |
| 5 | LGPD, expurgo, volume local (§14) | b9659c3 | código e teste local; UX e escala em staging pendentes |
| 5 | e-mail no núcleo de conversas e proposta por e-mail (§08, §09) | 88fb15a | código e teste local |
| 5 | cota de mídia, textos versionados, concorrência assistida, avaliação da IA, recortes (§07, §12, §13) | 8e43a25 | código e teste local |
| 5 | métricas por canal (§08) | 0180ef1 | código e teste local |
| 5 | acessibilidade e caminho origem–venda (§15) | 9afec09 | código; auditoria local com Supabase falso |
| 5 | verificador de tela no CI e configuração guiada (§15) | commits após 9afec09 | código e teste local; CI nunca rodou no GitHub |
| 6–7 | homologação (§16) e correções | — | não executada: depende de ambientes, chaves e autorizações |

## Subagentes
Desenvolvimento em no máximo duas frentes por vez. Não há registro, no repositório, de revisão independente das integrações críticas (§18): pendente.

## Decisões
- Sem migração para quotas, alertas, webchat, teto mensal e versões: usam `agent_memory`, `webhook_events`, `radar_settings.channels`, `ad_authorizations.actions`, `experiments.result` e `strategy_changes`.
- Única migração nova: `0025_studio_video_mime.sql` (não aplicada). Não existem 0022–0024.
- Webchat, proposta automática, alertas e expurgo nascem desligados.
- Pendência de decisão do dono: WhatsApp agendado à mão sai durante a pausa geral.

## Verificação (local, Node 24.19)
- Antes das duas últimas entregas (9afec09): typecheck, lint, build e 797 testes passam (2 pulados, 1 `todo`).
- Depois delas: typecheck, eslint e build passam; `npm test` tem 801 aprovados, 2 pulados, 1 `todo`; `npm run test:ui` aprova (505 aberturas de tela, 218 da auditoria sem violação, 20 conferências de fluxo), local com Supabase falso.
- Volume local: `VOLUME=1 npx vitest run tests/volume.test.ts --disableConsoleIntercept`. Números em `HOMOLOGACAO.md` (H24), medidos em b590ec2.

## Checkpoint
Entregáveis: `MATRIZ_FUNCIONAL.md`, `HOMOLOGACAO.md`, `INTEGRACOES.md`, `SEGURANCA.md`, `OPERACAO.md`, `ATIVACAO.md`, `BACKUP_RESTORE.md`, `APRENDIZADO.md`, `CONTINUACAO.md`.
