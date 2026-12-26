# Matriz funcional — Radar 2.1 (26/12/2026)

Base: `git log 739b4cb..HEAD` no branch `radar-2.1` (não publicado) e o código. Verificação do branch: typecheck, lint, build e 723 testes passam (1 pulado, 1 `todo`).

**Nada está 100% funcional:** nenhum fluxo foi homologado em ambiente real.

Colunas: **A** implementado no código · **B** teste local · **C** ligado ao fluxo · **D** homologado em ambiente real · **E** bloqueio externo. "Parc." = parcial. O teste local usa PGlite e provedores simulados.

## Frentes do 2.1

| Requisito (seção) | A | B | C | D | E / o que falta | Arquivos e telas | Commit / teste |
|---|---|---|---|---|---|---|---|
| Publicação segura, Preview, backup (4) | Não | — | — | Não | Backup não verificado; Preview sem variáveis | `docs/radar-2.1/SEGURANCA.md` | — |
| Recuperação de senha e convite (4) | Sim | Parc. | Sim | Parc. (convite/login no 2.0; e-mail de recuperação não) | SMTP próprio | `/senha`, `/convite` | anterior ao 2.1 |
| Pesquisa web (5) | Sim | Sim | Sim | Não | Chave Anthropic; nenhuma consulta real; precisão não medida | `modules/intel/{web-search,research}.ts`, `/sinais/pesquisas`, `/assistente` | d1fd441, c53e4f1 / `research` |
| Descoberta de novas fontes com inclusão sugerida (5) | Não | — | — | Não | A desenvolver | — | — |
| Ciclo do diretor, DAG, semana e canais (6) | Sim | Sim | Sim | Não | Agentes nascem desligados; nenhum ciclo real | `modules/agents/{cycle,plan,budget}.ts`, `/comando` | f0141d8, c53e4f1 / `orchestration` |
| Enriquecimento, score, fila, SLA (7) | Sim | Sim | Sim | Não | Precisão em amostra real de 30–50 empresas não medida | `modules/{contacts,scoring,crm}`, `/vendas`, `/hoje` | db0fa3a |
| Alerta do SLA por e-mail/push (7) | Não | — | — | Não | Só alertas internos | — | — |
| Cadências e e-mail (8) | Sim | Sim | Sim | Não | Conta, domínio e DNS; termos do Resend proíbem prospecção fria | `modules/cadence/`, `/cadencias`, `/configuracoes/email` | db0fa3a / `email` |
| Atendimento, catálogo, rascunho de cotação (9) | Sim | Sim | Sim | Não | WhatsApp oficial; catálogo com preço e custo | `modules/attendance/`, `/atendimento` | 7fb771d, 55a0656 / `attendance*` |
| Webchat e envio automático de proposta (9) | Não | — | — | Não | A desenvolver | — | — |
| Pausa, reativação e verba de anúncio (10) | Sim | Sim | Sim | Não | Contas, permissões, autorização; `ALLOW_LIVE_ADS` | `modules/ads/{adapter,executor}.ts`, `/anuncios/autorizacoes` | db54108 / `ads-adapter`, `marketing` |
| Landing pages por intenção e atribuição (10) | Sim | Parc. | Sim | Não | Publicar páginas; lead de teste real | `modules/site/templates.ts`, `/site`, `/s/[slug]` | ddd6b98 |
| Vídeo no estúdio (11) | Sim | Sim | Sim | Não | Chave Runway; bucket `private-files` não aceita `video/mp4` | `modules/studio/video.ts`, `/estudio` | c5f7988 / `studio` |
| Parceiros pela web, CNAEs (12) | Sim | Sim | Sim | Não | Chave Anthropic; nenhuma busca real | `modules/partnerships/`, `/parceiros` | 0fbed7c / `delta12` |
| PNCP: editais, PCA, atas, contratos (12) | Sim | Sim | Sim | Não | Agente `tenders` ligado; execução real não conferida | `modules/tenders/`, `/licitacoes` | 0fbed7c |
| Retenção e reativação sem envio duplo (12) | Sim | Sim | Sim | Não | WhatsApp oficial para enviar | `modules/{retention,reactivation}/` | 0fbed7c / `delta12` |
| Concorrência (12) | Do 2.0 | Sim | Parc. | Não | Sem mudança no 2.1 | `/concorrencia` | — |
| Tempo de operação (13) | Sim | Sim | Sim | Não | Precisa de registros reais | `modules/reports/time.ts`, `/resultados/tempo` | 55a0656 / `operations` |
| Aprendizado, simulador, versionamento de score/ICP (13) | Parc. | Parc. | Parc. | Não | Sem avanço específico no 2.1; sem amostra real | `modules/learning/`, `/resultados` | — |
| Saúde, heartbeat e alertas (14) | Sim | Sim | Sim | Não | Publicar; monitor externo opcional | `modules/health/`, `/api/health`, `/configuracoes/saude` | 55a0656 / `operations` |
| LGPD do titular (14) | Parc. | Sim | Sim | Não | Exporta, corrige, anonimiza; retenção só lista candidatos; há itens fora da anonimização | `modules/privacy/`, `/configuracoes/privacidade` | 55a0656 / `operations` |
| Volume, acessibilidade, desktop/mobile (14) | Parc. | Não | — | Não | Sem teste de volume nem homologação por navegador | `tests/e2e/roteiros.test.ts` (`todo`) | — |

## 12 fases do 2.0

Detalhe por fase em `docs/radar-2.0/HOMOLOGACAO.md`. Nenhuma homologada.

| Fase | A | B | C | D | Delta no 2.1 |
|---|---|---|---|---|---|
| 1. Fundação de agentes | Sim | Sim | Sim | Não | ciclo, teto diário (f0141d8, c53e4f1) |
| 2. Radar de inteligência | Parc. | Sim | Sim | Não | pesquisa web (d1fd441) |
| 3. Enriquecimento | Parc. | Sim | Sim | Não | entra no ciclo |
| 4. Priorização | Sim | Sim | Sim | Não | SLA com feriados (db0fa3a) |
| 5. Prospecção e cadências | Sim | Sim | Sim | Não | e-mail real desligado, descadastro (db0fa3a) |
| 6. Atendimento | Parc. | Sim | Sim | Não | catálogo, cotação, resposta por política (7fb771d) |
| 7. Marketing | Parc. | Sim | Sim | Não | adaptador de mudanças (db54108) |
| 8. Estúdio | Parc. | Sim | Sim | Não | vídeo (c5f7988) |
| 9. Catálogo e orçamentos | Sim | Sim | Sim | Não | rascunho pelo atendimento |
| 10. Parcerias e compras públicas | Parc. | Sim | Sim | Não | seção 12 (0fbed7c) |
| 11. Retenção | Parc. | Sim | Sim | Não | tarefa e reativação (0fbed7c) |
| 12. Resultados | Parc. | Sim | Sim | Não | tempo de operação (55a0656) |
