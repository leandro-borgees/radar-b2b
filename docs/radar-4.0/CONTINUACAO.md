# Continuação

| Item | Valor |
|---|---|
| Repositório / branch | este, `radar-4.0` (sem push) |
| SHA | `76c2d6b` (onda 1) + commit da onda 2 (conferir `git log`) |
| Base | `f5b5f48` |
| Testes finais | lint e typecheck ok; 1592 testes aprovados, 2 pulados, 1 pendente; verificador de tela (Supabase falso) com 597 aberturas, sem regressão crítica e 0 violações de acessibilidade. Depois disso entrou o expurgo por prazo de `google_writes`, conferido com os testes de retenção e privacidade |
| Banco | produção até 0059; 0060–0063 não aplicadas |

## Comandos
`npm run lint` · `npm run typecheck` · `npm test` · `npm run build` (precisa de variáveis de exemplo, como no CI) · `npm run test:ui`. Antes de mexer em Next, ler `AGENTS.md`.

## Próximos passos
1. Código:
   - origem por item/campo e cálculo de impostos (07); custo de imagem quando o provedor não informa (04);
   - LinkedIn, vídeo e carrossel por API; avaliação apagada no Google não detectada;
   - anexos e escolha de thread no rascunho; piso na importação de preço; fato ligado a trecho de documento;
   - processos iniciados pelo diretor; vincular campanha externa; cota por conta;
   - margem por produto no briefing e kits; comparação de kits na página pública;
   - pós-execução consultar provedor e registrar custo; medir imagens;
   - estados de conexão da seção 10; resultado de teste de provedor gravado; agregação de logs; `degraded` no monitor;
   - prévia de anonimização; rotação do token do webchat;
   - orientação editável de `signal_read`, `site_profile`, `competitor_extract`.
2. Recontar 69 requisitos e subrequisitos 3.0 (precisa do prompt 3.0).
3. Dono: [ATIVACAO](ATIVACAO.md). Depois N2 → N3 → N4 conforme [HOMOLOGACAO](HOMOLOGACAO.md).

Índice: [EXECUCAO](EXECUCAO.md) · [MATRIZ_FUNCIONAL](MATRIZ_FUNCIONAL.md) · [CONFORMIDADE](CONFORMIDADE.md) · [REGULARIZACAO_2.2](REGULARIZACAO_2.2.md) · [HOMOLOGACAO](HOMOLOGACAO.md) · [INTEGRACOES](INTEGRACOES.md) · [ARQUITETURA](ARQUITETURA_AI_WORKFORCE.md) · [SKILLS_PROCESSOS](SKILLS_PROCESSOS.md) · [SEGURANCA](SEGURANCA_PRIVACIDADE.md) · [BACKUP_RESTORE](BACKUP_RESTORE.md) · [METRICAS](METRICAS_RECEITA.md) · [OPERACAO](OPERACAO.md) · [ATIVACAO](ATIVACAO.md) · [PILOTO](PILOTO_COMERCIAL.md) · [RELEASE_NOTES](RELEASE_NOTES.md)
