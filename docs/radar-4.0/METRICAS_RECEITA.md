# Métricas e receita

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

Meta padrão no código: R$ 100.000/mês em **pedidos fechados válidos** (`DEFAULT_TARGET_CENTS`), editável. Nenhum resultado real foi medido nesta iniciativa.

| Conceito | Regra (fonte: `reports/`, `marketing/attribution`) |
|---|---|
| Pedido | oportunidade ganha; valor = versão aprovada mais recente de cada orçamento, líquida de desconto e cancelamento |
| Excluídos | marcados teste, simulação ou duplicado (`revenue_exclusions`) |
| Reaberto e ganho de novo | conta no mês original (decisão do dono pendente) |
| Faturado, recebido | lançamentos financeiros; separados de pedido |
| Margem | custo nulo = desconhecido, não zero; realizada exige versão aprovada e custo lançado |
| Atribuição | primeira origem imutável; primeira e última interação; origem desconhecida explícita |
| Eventos | versão 2; etapa por id/chave; sem data registrada fica sem data |
| Premissas da meta | marcadas como histórico, hipótese ou ausente, com tamanho de amostra |
| Custos | IA em US$; não somar com R$ nem com tempo poupado |
| Visitas | robôs óbvios à parte; não identificados com certeza |

Coortes, denominadores e exemplo de cálculo da meta: usar o simulador de `/resultados`. Exemplo do prompt, **hipótese e não promessa**: 100.000 / ticket 5.000 = 20 pedidos; 1 em 5 propostas vira pedido = 100 propostas; 3 em 10 leads viram proposta = 334 leads (cerca de 16 por dia útil em 22 dias).

Reconciliação independente dos indicadores (H38-12): NÃO TESTADO.
