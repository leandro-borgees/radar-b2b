# Execução — 3.8 / 3.9 / 4.0 (26/12/2026)

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

| Item | Estado |
|---|---|
| Base | `f5b5f48` (`main`, 3.7) |
| Onda 1 | commit `76c2d6b` |
| Onda 2 | commit seguinte a `76c2d6b` |
| Branch | `radar-4.0`: **não enviada** (sem push), **não publicada** |
| Produção | 3.7, migrations até `0059` (conferidas nesta sessão, somente leitura) |
| Migrations novas | `0060`–`0063` escritas, **não aplicadas em lugar nenhum** |
| Homologação | nenhuma evidência N2, N3, N4 ou N5; nenhum provedor real chamado |
| Ativação 4.0 | nada ativado |

## Testes
| Momento | Resultado | Observação |
|---|---|---|
| Linha de base | lint e typecheck ok; 1510 passaram, 3 falharam, 2 pulados, 1 `todo` | rodou enquanto agentes editavam arquivos: **não é linha de base limpa**; os mesmos testes passaram depois |
| Após a onda 1 | 1540 passaram, 2 pulados, 1 `todo` | — |
| Verificador de telas após a onda 1 | 597 aberturas, nenhuma regressão crítica, 0 violação de regra de acessibilidade | Supabase **falso**: é N1 |
| Final (após a onda 2) | lint e typecheck ok; 1592 testes aprovados, 2 pulados, 1 pendente; verificador de tela (Supabase falso) com 597 aberturas, sem regressão crítica e 0 violações de acessibilidade. Depois disso entrou o expurgo por prazo de `google_writes`, conferido com os testes de retenção e privacidade | — |

Pulados: avaliação de IA real e volume condicionado. `todo`: E2E com app e Supabase reais.

## Alterações
| Onda | Escopo |
|---|---|
| 1 | R38-04, 06, 11, 12, 14, 16, 17; Q22-01 (emergência fecha na dúvida); Q22-03 (concorrência no processo); migrations 0060, 0061 |
| 2 | R38-01, 02, 03, 05, 07, 08, 09, 10, 13, 15, 18; migrations 0062, 0063 |

## Revisões
Duas revisões independentes, somente leitura; os achados delas foram corrigidos. Não substituem homologação.

## Decisões mantidas
Efeitos novos desligados por flag; nada aplicado ou publicado; sem Opus; pedido reaberto segue no mês original.

## Bloqueios
Sem staging, sem contas/credenciais de teste exercitadas, sem amostra de empresas. Lista única do dono em [ATIVACAO](ATIVACAO.md).
